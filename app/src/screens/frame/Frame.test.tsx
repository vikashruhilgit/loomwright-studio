// @vitest-environment jsdom
// D338: Frame's page: the examples and their shapes, and Install Frame, which sends one press and says what came of it.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { FrameInstallRun, FrameItem, FrameLibraryResponse, FrameResponse } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { KINDS } from "./examples";
import { FrameScreen } from "./FrameScreen";
import { screen as frame } from "./index";

const COMMANDS = ["claude plugin marketplace update atelier", "claude plugin install frame@atelier"];
const view = (extra: Partial<FrameResponse> = {}): FrameResponse => ({ install: { state: "missing", version: null, reason: null }, commands: COMMANDS, run: null, making: null, ...extra });
const run = (extra: Partial<FrameInstallRun> = {}): FrameInstallRun => ({ state: "running", started_at: "2027-01-01T10:00:00.000Z", finished_at: null, steps: [], message: null, ...extra });
const HERE = view({ install: { state: "installed", version: "0.4.0", reason: null } });

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, "api");
  window.location.hash = "";
});

function open(now: () => FrameResponse, library?: () => FrameLibraryResponse) {
  const fake = fakeBridge();
  if (library !== undefined) fake.route("GET /frame/library", () => ok(library()));
  fake.route("GET /frame", () => ok(now()));
  Object.defineProperty(window, "api", { value: fake.bridge, configurable: true });
  render(<FrameScreen pollMs={10} />);
  return fake;
}

describe("the page", () => {
  it("is in the menu between Loomwright and Automations, with no key", () => {
    expect(frame).toMatchObject({ id: "frame", nav: { label: "Frame", order: 6.7 } });
    expect(frame.nav?.shortcut).toBeUndefined();
  });

  it("shows one example of each of the five kinds, in its shape, and its words", async () => {
    open(() => HERE);
    const kinds = within(screen.getByRole("group", { name: "What Frame makes" }));
    expect(kinds.getAllByRole("button").map((b) => b.textContent)).toEqual(["Still", "Moving", "Reel", "Film", "Series"]);
    for (const k of KINDS) {
      fireEvent.click(kinds.getByRole("button", { name: k.name }));
      expect(kinds.getAllByRole("button").filter((b) => b.getAttribute("aria-pressed") === "true").map((b) => b.textContent)).toEqual([k.name]);
      const picture = screen.getByTestId("frame-example");
      expect(picture.getAttribute("alt")).toBe(`Example: ${k.idea}`);
      expect((picture.closest(".frame-wood") as HTMLElement).style.getPropertyValue("--frame-ratio")).toBe(String(k.ratio));
      expect(picture.parentElement?.querySelector("source")?.getAttribute("media") ?? null).toBe(k.moves === undefined ? null : "(prefers-reduced-motion: no-preference)");
    }
    await screen.findByTestId("frame-ready");
  });

  it("has the idea box for a still, and says plainly what can't be made here yet", async () => {
    open(() => HERE);
    const kinds = ["Still", "Moving", "Reel", "Film", "Series"];
    await screen.findByLabelText("Your idea");
    for (const [name, extra] of [["Moving", []], ["Reel", []], ["Film", ["Name a film"]], ["Series", ["Name a series"]]] as const) {
      fireEvent.click(screen.getByRole("button", { name }));
      expect(screen.getByTestId("frame-ready").textContent).toContain("can’t be made from this page yet");
      expect(screen.queryByRole("textbox")).toBeNull();
      expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["Library", ...kinds, ...extra]);
    }
  });

  it("says when Frame is switched off, and when nobody can tell, and offers no install for either", async () => {
    open(() => view({ install: { state: "off", version: "0.4.0", reason: null } }));
    await screen.findByTestId("frame-off");
    expect(screen.queryByTestId("frame-install")).toBeNull();
    cleanup();
    open(() => view({ install: { state: "unreadable", version: null, reason: "the list is not JSON" } }));
    expect((await screen.findByTestId("frame-unreadable")).textContent).toContain("the list is not JSON");
    expect(screen.queryByTestId("frame-install")).toBeNull();
  });
});

describe("Install Frame", () => {
  it("names both commands first, sends one press, and shows Frame once it is there", async () => {
    let now = view();
    const fake = open(() => now);
    fake.route("POST /frame/install", () => {
      now = view({ run: run() });
      return ok(now);
    });
    const missing = await screen.findByTestId("frame-missing");
    for (const c of COMMANDS) expect(missing.textContent).toContain(c);
    expect(fake.requestsTo("POST /frame/install")).toHaveLength(0);
    fireEvent.click(screen.getByTestId("frame-install"));
    await waitFor(() => expect(screen.getByTestId("frame-install").textContent).toBe("Installing Frame"));
    fireEvent.click(screen.getByTestId("frame-install"));
    now = { ...HERE, run: run({ state: "installed" }) };
    await screen.findByTestId("frame-ready");
    expect(fake.requestsTo("POST /frame/install")).toHaveLength(1);
  });

  it("says why it didn't work, with what the command said, and can be pressed again", async () => {
    open(() => view({ run: run({ state: "failed", message: "claude plugin marketplace update atelier did not work", steps: [{ command: COMMANDS[0] as string, exit: 1, output: "no network" }] }) }));
    const failed = await screen.findByTestId("frame-install-failed");
    expect(failed.textContent).toContain("Frame wasn’t installed: claude plugin marketplace update atelier did not work.");
    expect(failed.textContent).toContain("no network");
    expect(screen.getByTestId("frame-install").getAttribute("aria-busy")).toBeNull();
  });

  it("says so when the kernel refuses the press", async () => {
    const fake = open(() => view());
    fake.route("POST /frame/install", () => ({ ok: false, status: 409, body: { error: "kill_switch_engaged", message: "everything is stopped" } }) as never);
    fireEvent.click(await screen.findByTestId("frame-install"));
    expect((await screen.findByTestId("frame-problem")).textContent).toContain("Nothing was installed");
  });
});

const said = (status: number, error: string) => ({ ok: false, status, body: { error, message: error } }) as never;
const item = (id: string, kind: FrameItem["kind"], name: string, extra: Partial<FrameItem> = {}): FrameItem => ({ id, kind, name, folder: null, at: "2027-01-01T10:00:00.000Z", who: "done", picture: null, moving: null, inside: null, gone: false, approved: 0, size: null, ...extra });
const shelf = (extra: Partial<FrameLibraryResponse> = {}): FrameLibraryResponse => ({
  folders: [{ id: 1, name: "Blog" }, { id: 2, name: "Shop" }],
  items: [
    item("project:7", "film", "Red umbrella", { who: null, inside: { made: 3, waiting: 1 }, at: "2027-01-02T10:00:00.000Z" }),
    item("made:photo:mug", "still", "mug", { folder: 1, at: "2027-01-03T10:00:00.000Z" }),
    item("made:gif:cat", "moving", "cat", { who: "working" }),
  ],
  made: { state: "ok", version: "0.5.0", reason: null },
  no_trash: null,
  ...extra,
});
const names = () => screen.queryAllByTestId("frame-item").map((i) => i.querySelector("strong")?.textContent);

describe("naming a film or a series", () => {
  it("is offered for those two only, and makes it with its name", async () => {
    const fake = open(() => HERE);
    fake.route("GET /frame/library", () => ok(shelf()));
    fake.route("POST /frame/projects", () => ok({ id: 8, kind: "series", name: "Night market" }));
    for (const kind of ["Still", "Moving", "Reel"]) {
      fireEvent.click(screen.getByRole("button", { name: kind }));
      expect(screen.queryByRole("button", { name: /^Name a/ })).toBeNull();
    }
    fireEvent.click(screen.getByRole("button", { name: "Series" }));
    fireEvent.click(screen.getByRole("button", { name: "Name a series" }));
    const create = await screen.findByRole<HTMLButtonElement>("button", { name: "Create series" });
    expect(create.disabled).toBe(true);
    // No shape, quality or AI to choose: nothing could take it yet.
    expect(screen.getAllByRole("button").map((b) => b.textContent)).toEqual(["‹ Frame", "Create series"]);
    fireEvent.change(screen.getByLabelText("Name of the series"), { target: { value: "Night market" } });
    fireEvent.click(create);
    await screen.findByTestId("frame-library");
    expect(fake.requestsTo("POST /frame/projects").map((r) => r.req.body)).toEqual([{ kind: "series", name: "Night market" }]);
  });

  it("says when the name is taken, keeps what was typed, and says what to do about a blocked folder", async () => {
    const fake = open(() => HERE);
    let error = "name_taken";
    fake.route("POST /frame/projects", () => said(409, error));
    fireEvent.click(screen.getByRole("button", { name: "Film" }));
    fireEvent.click(screen.getByRole("button", { name: "Name a film" }));
    const field = await screen.findByLabelText<HTMLInputElement>("Name of the film");
    fireEvent.change(field, { target: { value: "Red umbrella" } });
    fireEvent.click(screen.getByRole("button", { name: "Create film" }));
    await screen.findByText("A film or series already has that name.");
    expect(field.value).toBe("Red umbrella");
    error = "frame_home_blocked";
    fireEvent.click(screen.getByRole("button", { name: "Create film" }));
    expect((await screen.findByTestId("frame-naming-problem")).textContent).toContain("Move it away, then try again");
  });
});

describe("the Library", () => {
  function openLibrary(now: () => FrameLibraryResponse) {
    window.location.hash = "#/frame/library";
    return open(() => HERE, now);
  }

  it("opens from Frame's page and goes back to it", async () => {
    open(() => HERE, () => shelf());
    fireEvent.click(screen.getByRole("button", { name: "Library" }));
    await screen.findByTestId("frame-library");
    fireEvent.click(screen.getByRole("button", { name: "‹ Frame" }));
    await screen.findByTestId("screen-frame");
  });

  it("shows everything, one kind or one folder, with how many, newest first or by name", async () => {
    openLibrary(() => shelf());
    await waitFor(() => expect(names()).toEqual(["Mug", "Red umbrella", "Cat"]));
    fireEvent.change(screen.getByLabelText("Sort"), { target: { value: "name" } });
    expect(names()).toEqual(["Cat", "Mug", "Red umbrella"]);
    const nav = within(screen.getByRole("navigation", { name: "What to show" }));
    expect(nav.getAllByRole("button").map((b) => b.textContent)).toEqual(["Everything3", "Stills1", "Moving1", "Reels0", "Films1", "Series0", "Blog1", "Shop0"]);
    fireEvent.click(nav.getByRole("button", { name: /^Films/ }));
    expect(names()).toEqual(["Red umbrella"]);
    fireEvent.click(nav.getByRole("button", { name: /^Reels/ }));
    expect(screen.getByTestId("frame-library-empty").textContent).toBe("No reels yet.");
    fireEvent.click(nav.getByRole("button", { name: /^Blog/ }));
    expect(names()).toEqual(["Mug"]);
    fireEvent.click(nav.getByRole("button", { name: /^Shop/ }));
    expect(screen.getByTestId("frame-library-empty").textContent).toContain("Nothing in this folder yet");
  });

  it("puts a thing in a folder by dragging it, or from its own list", async () => {
    const fake = openLibrary(() => shelf());
    fake.route("PUT /frame/library/place", () => ok({ moved: [], failed: [] }));
    await waitFor(() => expect(names()).toHaveLength(3));
    const sent = () => fake.requestsTo("PUT /frame/library/place").map((r) => r.req.body);
    const dataTransfer = { setData: () => undefined, effectAllowed: "" };
    const mug = screen.getAllByTestId("frame-item")[0] as HTMLElement;
    fireEvent.dragStart(mug, { dataTransfer });
    fireEvent.drop(screen.getByRole("button", { name: /^Blog/ }), { dataTransfer });
    expect(sent()).toEqual([]);
    fireEvent.dragStart(mug, { dataTransfer });
    fireEvent.dragOver(screen.getByRole("button", { name: /^Shop/ }), { dataTransfer });
    fireEvent.drop(screen.getByRole("button", { name: /^Shop/ }), { dataTransfer });
    await waitFor(() => expect(sent()).toEqual([{ items: ["made:photo:mug"], folder: 2 }]));
    fireEvent.change(screen.getByLabelText("Folder for Cat"), { target: { value: "1" } });
    await waitFor(() => expect(sent()).toHaveLength(2));
    await waitFor(() => expect(screen.getByLabelText<HTMLSelectElement>("Folder for Mug").disabled).toBe(false));
    fireEvent.change(screen.getByLabelText("Folder for Mug"), { target: { value: "" } });
    await waitFor(() => expect(sent().slice(1)).toEqual([{ items: ["made:gif:cat"], folder: 1 }, { items: ["made:photo:mug"], folder: null }]));
  });

  it("says when moving something is refused", async () => {
    const fake = openLibrary(() => shelf());
    fake.route("PUT /frame/library/place", () => said(404, "item_not_found"));
    fireEvent.change(await screen.findByLabelText("Folder for Cat"), { target: { value: "1" } });
    expect((await screen.findByTestId("frame-library-problem")).textContent).toContain("Nothing was moved");
  });

  it("makes, renames and removes a folder, and says what removing does before it does it", async () => {
    let now = shelf({ folders: [] });
    const fake = openLibrary(() => now);
    fake.route("POST /frame/library/folders", () => {
      now = shelf();
      return ok({ id: 1, name: "Blog" });
    });
    fake.route("PUT /frame/library/folders/:id", () => said(409, "name_taken"));
    fake.route("DELETE /frame/library/folders/:id", () => {
      now = shelf({ folders: [{ id: 2, name: "Shop" }] });
      return ok({ id: 1, name: "Blog" });
    });
    await waitFor(() => expect(names()).toHaveLength(3));
    expect(screen.queryByLabelText("Folder for Mug")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "New folder" }));
    fireEvent.change(screen.getByLabelText("Name of the folder"), { target: { value: "Blog" } });
    fireEvent.click(screen.getByRole("button", { name: "Make folder" }));
    fireEvent.click(await screen.findByRole("button", { name: /^Blog/ }));
    fireEvent.click(screen.getByRole("button", { name: "Rename folder" }));
    expect(screen.getByLabelText<HTMLInputElement>("Name of the folder").value).toBe("Blog");
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Rename" }));
    await screen.findByText("You already have a folder with that name.");
    fireEvent.click(screen.getByRole("button", { name: /^Cancel/ }));
    fireEvent.click(screen.getByRole("button", { name: "Remove folder" }));
    const ask = screen.getByRole("alertdialog");
    expect(ask.textContent).toContain("1 thing in it will be in no folder. Nothing you made is deleted.");
    expect(fake.requestsTo("DELETE /frame/library/folders/:id")).toHaveLength(0);
    fireEvent.click(within(ask).getByRole("button", { name: "Remove folder" }));
    await waitFor(() => expect(names()).toHaveLength(3));
    expect(fake.requestsTo("DELETE /frame/library/folders/:id").map((r) => r.req.params)).toEqual([{ id: 1 }]);
  });

  it("renames a film, and offers no renaming for what Frame named", async () => {
    const fake = openLibrary(() => shelf());
    fake.route("PUT /frame/projects/:id", () => ok({ id: 7, kind: "film", name: "Blue umbrella" }));
    fireEvent.click(await screen.findByRole("button", { name: "Rename Red umbrella" }));
    expect(screen.queryByRole("button", { name: "Rename mug" })).toBeNull();
    fireEvent.change(screen.getByLabelText("Name of the film"), { target: { value: "Blue umbrella" } });
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Rename" }));
    await waitFor(() => expect(fake.requestsTo("PUT /frame/projects/:id").map((r) => [r.req.params, r.req.body])).toEqual([[{ id: "7" }, { name: "Blue umbrella" }]]));
  });

  it("says plainly why what was made can't be listed, and when a folder is missing from the disk", async () => {
    const note = () => screen.queryByTestId("frame-library-note")?.textContent ?? "";
    for (const [state, words] of [
      ["missing", "once Frame is installed"],
      ["old", "Frame 0.4.0 is too old to say what it made. It can from version 0.5.0."],
      ["off", "switched off"],
      ["failed", "couldn’t say everything it made: it took too long."],
    ] as const) {
      openLibrary(() => shelf({ items: [item("project:7", "film", "Red umbrella", { who: null, gone: true })], made: { state, version: "0.4.0", reason: state === "failed" ? "it took too long" : null } }));
      await screen.findByText("Its folder is missing from your computer");
      expect(note()).toContain(words);
      cleanup();
    }
    openLibrary(() => shelf());
    await waitFor(() => expect(names()).toHaveLength(3));
    expect(note()).toBe("");
  });
});
