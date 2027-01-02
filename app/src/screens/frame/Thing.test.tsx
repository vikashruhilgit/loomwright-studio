// @vitest-environment jsdom
// D340: the Library's pictures, a film's things, and one thing with its versions, its faults and Approve.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FrameInsideResponse, FrameItem, FrameLibraryResponse, FrameThing, FrameVersion } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import { FrameScreen } from "./FrameScreen";

const SHA = "a".repeat(64);
const version = (id: string, extra: Partial<FrameVersion> = {}): FrameVersion => ({
  id, moves: false, picture: `key-${id}`, clip: null, sha: SHA, maker: "grok", rejected: null, faults: [], blocked: null,
  seen: [{ text: "One red mug", unwanted: false, answer: "yes", saw: "a red mug" }, { text: "Writing", unwanted: true, answer: "yes", saw: "" }], ...extra,
});
const BLUE = version("v2", { sha: "b".repeat(64), faults: ["One red mug (it is blue)", "Odd: two handles"], seen: [{ text: "One red mug", unwanted: false, answer: "no", saw: "it is blue" }, { text: "Writing", unwanted: true, answer: "yes", saw: "" }] });
const thing = (extra: Partial<FrameThing> = {}): FrameThing => ({ item: "made:photo:mug", name: "mug", kind: "still", project: null, words: "a red mug", versions: [version("v1"), BLUE], best: "v1", approved: null, finished: null, finished_clip: null, unfinished: false, finish_message: null, making: null, ...extra });
const item = (id: string, kind: FrameItem["kind"], name: string, extra: Partial<FrameItem> = {}): FrameItem => ({ id, kind, name, folder: null, at: null, who: "done", picture: null, moving: null, inside: null, gone: false, approved: 0, size: null, ...extra });
const MADE: FrameLibraryResponse["made"] = { state: "ok", version: "0.5.0", reason: null };
const said = (status: number, error: string) => ({ ok: false, status, body: { error, message: error } }) as never;

let fake: ReturnType<typeof fakeBridge>;
beforeEach(() => {
  fake = fakeBridge();
  fake.route("GET /frame/picture/:key", () => ok({ type: "image/png", data: "QUJD" }));
  Object.defineProperty(window, "api", { value: fake.bridge, configurable: true });
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, "api");
  window.location.hash = "";
});
function open(hash: string): void {
  window.location.hash = hash;
  render(<FrameScreen pollMs={10} />);
}
function openThing(now: () => FrameThing = thing): void {
  fake.route("GET /frame/thing", () => ok(now()));
  open("#/frame/library/thing/made%3Aphoto%3Amug");
}
const large = (name: string) => screen.findByRole("img", { name });
const press = () => screen.queryByRole<HTMLButtonElement>("button", { name: "Approve this one" });
const sent = () => fake.requestsTo("POST /frame/approve").map((r) => r.req.body);

describe("the Library's pictures", () => {
  it("shows a thing's picture, and its kind where there is none or it can't be shown", async () => {
    fake.route("GET /frame/picture/:key", (req: { params?: Record<string, unknown> }) => (req.params?.key === "gone" ? said(404, "picture_not_shown") : ok({ type: "image/png", data: "QUJD" })));
    fake.route("GET /frame/library", () => ok({ folders: [], items: [item("made:photo:mug", "still", "mug", { picture: "lib-1" }), item("made:photo:cup", "still", "cup", { picture: "gone" }), item("made:photo:new", "still", "new", { who: "approved" })], made: MADE, no_trash: null }));
    open("#/frame/library");
    const tile = async (name: string) => (await screen.findByText(name)).closest("li") as HTMLElement;
    await waitFor(async () => expect((await tile("Mug")).querySelector("img")?.getAttribute("src")).toBe("data:image/png;base64,QUJD"));
    await waitFor(() => expect(fake.requestsTo("GET /frame/picture/:key").map((r) => r.req.params?.key).sort()).toEqual(["gone", "lib-1"]));
    expect((await tile("Cup")).querySelector("img")).toBeNull();
    expect((await tile("Cup")).querySelector("svg")).not.toBeNull();
    expect((await tile("New")).textContent).toContain("Approved, being finished");
  });

  it("opens a thing and comes back to the same list, and opens nothing that has no page", async () => {
    fake.route("GET /frame/library", () => ok({ folders: [], items: [item("made:photo:mug", "still", "mug"), item("made:film:short", "film", "short"), item("made:unknown:odd", "unknown", "odd", { who: "broken" }), item("project:7", "film", "lost", { who: null, gone: true })], made: MADE, no_trash: null }));
    fake.route("GET /frame/thing", () => ok(thing()));
    open("#/frame/library");
    fireEvent.click(await screen.findByRole("button", { name: /^Stills/ }));
    expect(screen.queryByText("Short")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Everything/ }));
    for (const name of ["Short", "Odd", "lost"]) expect(screen.getByText(name).closest("button")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Stills/ }));
    fireEvent.click(screen.getByText("Mug"));
    await screen.findByTestId("frame-thing");
    await waitFor(() => expect(fake.requestsTo("GET /frame/thing")[0]?.req.query).toEqual({ item: "made:photo:mug" }));
    fireEvent.click(screen.getByRole("button", { name: "‹ Library" }));
    expect((await screen.findByRole("button", { name: /^Stills/ })).getAttribute("aria-pressed")).toBe("true");
  });

  it("opens a film to the things in it, and says why when Frame can't", async () => {
    let now: FrameInsideResponse = { id: 7, kind: "film", name: "Red umbrella", gone: false, items: [item("in:7:photo:mira", "still", "mira")], made: MADE, no_trash: null };
    fake.route("GET /frame/projects/:id", () => ok(now));
    fake.route("GET /frame/thing", () => ok(thing({ name: "mira", project: { id: 7, name: "Red umbrella" } })));
    open("#/frame/library/project/7");
    fireEvent.click(await screen.findByText("Mira"));
    fireEvent.click(await screen.findByRole("button", { name: "‹ Red umbrella" }));
    await screen.findByTestId("frame-project");
    now = { ...now, items: [], made: { state: "old", version: "0.4.0", reason: null } };
    cleanup();
    open("#/frame/library/project/7");
    expect((await screen.findByTestId("frame-project-note")).textContent).toContain("Frame 0.4.0 is too old");
  });
});

describe("one thing", () => {
  it("shows Frame's pick large, and another one when it is chosen", async () => {
    openThing();
    await large("Version 1");
    const strip = within(screen.getByRole("group", { name: "Versions" }));
    expect(strip.getAllByRole("button").map((b) => [b.getAttribute("aria-label"), b.textContent, b.getAttribute("aria-pressed")])).toEqual([["Version 1, 2 of 2 right", "2 of 2", "true"], ["Version 2, 1 of 2 right", "1 of 2", "false"]]);
    fireEvent.click(strip.getByRole("button", { name: /^Version 2/ }));
    await large("Version 2");
    expect(screen.queryByTestId("frame-seen")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "What a fresh viewer saw" }));
    expect([...screen.getByTestId("frame-seen").querySelectorAll("li")].map((l) => l.textContent)).toEqual(["Wrong: One red mug: it is blue", "Right: Without: Writing", "Odd: two handles"]);
  });

  it("has no button for what isn't built", async () => {
    openThing();
    await large("Version 1");
    expect(screen.getAllByRole("button").map((b) => b.getAttribute("aria-label") ?? b.textContent)).toEqual(["‹ Library", "Approve this one", "Version 1, 2 of 2 right", "Version 2, 1 of 2 right", "What a fresh viewer saw"]);
  });

  it("approves only the picture that is on the screen, by its version and fingerprint", async () => {
    let now = thing();
    openThing(() => now);
    fake.route("POST /frame/approve", () => {
      now = thing({ approved: { version: "v1", here: true, current: true }, versions: now.versions.map((v) => ({ ...v, blocked: "closed" as const })) });
      return ok(now);
    });
    const picture = await large("Version 1");
    expect(press()?.disabled).toBe(true);
    fireEvent.load(picture);
    await waitFor(() => expect(press()?.disabled).toBe(false));
    fireEvent.click(press() as HTMLElement);
    expect((await screen.findByTestId("frame-approved")).textContent).toBe("Approved by you");
    expect(sent()).toEqual([{ item: "made:photo:mug", version: "v1", sha: SHA, accept: [] }]);
    expect(press()).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /^Version 2/ }));
    expect(await screen.findByText("Another version is approved.")).toBeTruthy();
  });

  it("with faults left, names them and asks once more", async () => {
    openThing(() => thing({ best: "v2" }));
    fake.route("POST /frame/approve", () => said(409, "faults_left"));
    fireEvent.load(await large("Version 2"));
    fireEvent.click(press() as HTMLElement);
    const ask = within(screen.getByRole("dialog"));
    for (const f of BLUE.faults) ask.getByText(f);
    expect(sent()).toEqual([]);
    fireEvent.click(ask.getByRole("button", { name: /^Cancel/ }));
    expect(sent()).toEqual([]);
    fireEvent.click(press() as HTMLElement);
    fireEvent.click(screen.getByRole("button", { name: "Approve it anyway" }));
    expect((await screen.findByTestId("frame-thing-problem")).textContent).toContain("Nothing was approved");
    expect(sent()).toEqual([{ item: "made:photo:mug", version: "v2", sha: BLUE.sha, accept: BLUE.faults }]);
  });

  it("doesn't say that nothing was approved when Frame's answer was lost", async () => {
    openThing(() => thing());
    fake.route("POST /frame/approve", () => said(502, "approval_unknown"));
    fireEvent.load(await large("Version 1"));
    await waitFor(() => expect(press()?.disabled).toBe(false));
    fireEvent.click(press() as HTMLElement);
    const problem = (await screen.findByTestId("frame-thing-problem")).textContent;
    expect(problem).toContain("Studio can't tell if that worked");
    expect(problem).not.toContain("othing was approved");
  });

  it("can't approve a picture that can't be shown", async () => {
    fake.route("GET /frame/picture/:key", () => said(404, "picture_not_shown"));
    openThing();
    await screen.findByText(/Studio can’t show this picture/);
    expect(press()?.disabled).toBe(true);
  });

  it("offers no Approve for a version that isn't ready, and says why", async () => {
    for (const [blocked, words] of [["rejected", "You turned this one down: too dark"], ["changed", "Its file has changed"], ["viewer", "A fresh viewer has to look at it"], ["list", "What it is checked against has changed"], ["clip", "Clips can’t be played or approved here yet."]] as const) {
      openThing(() => thing({ versions: [version("v1", { blocked, rejected: blocked === "rejected" ? "too dark" : null, picture: blocked === "clip" || blocked === "changed" ? null : "key-v1" })] }));
      await screen.findByText(new RegExp(words.replace("?", "\\?")));
      expect(press()).toBeNull();
      cleanup();
    }
  });

  it("says when it was approved, but not with the button here", async () => {
    openThing(() => thing({ approved: { version: "v1", here: false, current: true } }));
    expect((await screen.findByTestId("frame-outside")).textContent).toContain("nobody pressed the button here");
    expect(screen.getByTestId("frame-approved").textContent).toBe("Approved outside Studio");
  });

  it("shows the finished GIF first, and says when Frame can't answer", async () => {
    openThing(() => thing({ finished: "key-gif" }));
    await large("The finished GIF");
    expect(press()).toBeNull();
    cleanup();
    fake.route("GET /frame/thing", () => said(409, "frame_unavailable"));
    open("#/frame/library/thing/made%3Aphoto%3Amug");
    await screen.findByTestId("frame-thing-read");
  });

  it("says when no fresh viewer has looked, why, and asks for one only on a press", async () => {
    let now = thing({ versions: [version("v1", { seen: [], blocked: "viewer" })], best: null, making: { id: 3, status: "done", message: null, look_message: "it ended without an answer" } });
    openThing(() => now);
    fake.route("POST /frame/making/:id/look", () => {
      now = { ...now, making: { id: 3, status: "looking", message: null, look_message: null } };
      return ok({});
    });
    const note = await screen.findByTestId("frame-unseen");
    expect(note.textContent).toContain("it ended without an answer");
    expect(note.textContent).toContain("It uses Claude tokens.");
    expect(fake.requestsTo("POST /frame/making/:id/look")).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Have them looked at" }));
    await screen.findByText(/A fresh viewer is looking/);
    expect(screen.queryByTestId("frame-unseen")).toBeNull();
    expect(fake.requestsTo("POST /frame/making/:id/look").map((r) => r.req.params)).toEqual([{ id: "3" }]);
  });

  it("says when the finished file failed, and makes it on a press", async () => {
    let now = thing({ approved: { version: "v1", here: true, current: true }, unfinished: true });
    openThing(() => now);
    let works = false;
    fake.route("POST /frame/finish", () => ok(works ? (now = { ...now, unfinished: false }) : { ...now, finish_message: "the disk is full" }));
    fireEvent.click(await screen.findByRole("button", { name: "Make the finished file" }));
    await waitFor(() => expect(screen.getByTestId("frame-unfinished").textContent).toContain("the disk is full"));
    works = true;
    fireEvent.click(screen.getByRole("button", { name: "Make the finished file" }));
    await waitFor(() => expect(screen.queryByTestId("frame-unfinished")).toBeNull());
  });

  it("offers no new look where none could help, and says why", async () => {
    const large = version("v2", { seen: null, blocked: "too_large" });
    const made = { id: 3, status: "done", message: null, look_message: null } as const;
    openThing(() => thing({ versions: [version("v1"), large], making: made }));
    expect((await screen.findByTestId("frame-unfit")).textContent).toBe("Version 2 is too large for a fresh viewer to look at, so it can’t be checked or approved here. Asking again wouldn’t change that. You can still approve another one.");
    expect(screen.queryByRole("button", { name: "Have them looked at" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Version 2, not looked at yet" }));
    await screen.findByText(/Its file is too large for a fresh viewer/);
    expect(press()).toBeNull();
    cleanup();
    // One that only waits can still be looked at.
    openThing(() => thing({ versions: [version("v1", { seen: null, blocked: "viewer" }), large], making: made }));
    expect((await screen.findByTestId("frame-unseen")).textContent).toContain("No fresh viewer has looked at version 1 yet.");
    expect(screen.getByRole("button", { name: "Have them looked at" })).toBeTruthy();
  });

  it("says so where nobody has looked, and reads a name as words", async () => {
    openThing(() => thing({ name: "one-red-mug-on-a-wooden-table-2", versions: [version("v1", { seen: [] }), version("v2", { seen: null })] }));
    await screen.findByRole("heading", { name: "One red mug on a wooden table 2" });
    const strip = within(screen.getByRole("group", { name: "Versions" }));
    expect(strip.getAllByRole("button").map((b) => b.textContent)).toEqual(["Not looked at yet", "Not looked at yet"]);
    expect(screen.queryByRole("button", { name: "What a fresh viewer saw" })).toBeNull();
  });
});
