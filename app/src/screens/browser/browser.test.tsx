// @vitest-environment jsdom
// The Browser screen (D230, D263): its frame, the one row, the four states, Stop, and the sign on the bottom bar.
import { sentText, whatSent } from "./task";
import { act, cleanup, fireEvent, render, screen as page, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SCREENS, screenForHash } from "../../App";
import type { WindowPlace, BrowserStep, BrowserTask, BrowserTaskAsked, StudioBridge } from "../../api/contract";
import { readDraft, writeDraft } from "../../shell/navigation";
import { NAV_GLYPHS, Sidebar } from "../../shell/Sidebar";
import { placeName } from "../../shell/place-name";
import { fakeBridge, ok } from "../../store/fake-bridge";
import type { FakeBridge } from "../../store/fake-bridge";
import { liveStoreFor } from "../../store/react";
import { menubarActions } from "../menubar/MenubarHost";
import type { ScreenDefinition } from "../types";
import { DockSign } from "./DockSign";
import { BrowserScreen, browserNav, screen, shownParts } from "./index";
import { placeOf } from "./OwnPage";
import { openBrowser } from "./page-view";
import type { BrowserPart } from "./part";
import { TabList } from "./TabList";
import { BrowserRow, TaskBody } from "./TaskPart";
import { endedText, pageNow, stepText } from "./task";

const at = "2026-12-28T09:02:00.000Z";
const task = (fields: Partial<BrowserTask> = {}): BrowserTask => ({
  id: 7, agent: "wright", task: "Find when the winter boats run.", model: "claude-sonnet-5-6", model_by: "setting", sites: null,
  limits: { pages: 20, tokens: 200_000, pause_seconds: 5, minutes: 10 }, status: "running", outcome: null, pages: 2, tokens: 1_000, started_at: at, ended_at: null, asked_message: 41, ...fields,
});
const step = (did: BrowserStep["did"], address: string | null, refused: string | null = null): BrowserStep => ({ at, did, site: address === null ? null : new URL(address).hostname, address, refused });
const STEPS = [step("opened", "https://www.tidewater.example/"), step("scrolled", null), step("opened", "https://tidewater.example/news/winter-sailings")];

/** A kernel with these tasks. `access` is what each member may do with the browser. */
const ASKED: BrowserTaskAsked = { text: "When do the winter boats run?", typed: true, continues: null, workspace: null };
function kernel(tasks: BrowserTask[], access: Record<string, "off" | "public"> = { wright: "public" }, steps = STEPS): FakeBridge & { tasks: BrowserTask[]; asked: BrowserTaskAsked | null } {
  const fake = Object.assign(fakeBridge(), { tasks, asked: ASKED as BrowserTaskAsked | null });
  const running = () => fake.tasks.find((t) => t.status === "running")?.id ?? null;
  fake.route("GET /browser/tasks", () => ok({ running: running(), tasks: fake.tasks }));
  fake.route("GET /browser/tasks/:id", () => ok({ task: { ...fake.tasks[0], report: null }, steps, asked: fake.asked }));
  fake.route("GET /agents", () => ok({ agents: Object.keys(access).map((id) => ({ id, display_name: id === "wright" ? "Wright" : "Scout" })) }));
  fake.route("GET /agents/:id/edit", (req) => ok({ id: req.params?.id, version: "1", values: { browser: { access: access[String(req.params?.id)] } }, role: null, manages: [] }));
  return fake;
}

beforeEach(() => void (window.location.hash = "#/browser"));
afterEach(() => {
  cleanup();
  window.location.hash = "";
  writeDraft("chat:wright", "");
});

const part = (words: string, shows = true): BrowserPart => ({ shows: () => shows, Component: () => <p>{words}</p> });

describe("the Browser screen's frame", () => {
  const { bridge: api } = fakeBridge();
  it("a run without the kernel's bridge has no sidebar entry, and its address says so", () => {
    expect(shownParts(undefined)).toEqual([]);
    expect(screen.nav).toBeUndefined();
    expect(screenForHash("#/browser")).toBe(screen);
    render(<BrowserScreen api={undefined} shown={[]} />);
    expect(page.getByTestId("screen-browser").textContent).toBe("There is nothing here yet.");
  });

  it("with it, Wright's part shows and the signed-in sites don't yet", () => {
    expect(shownParts(api)).toHaveLength(1);
  });

  it("shows only the parts that have something, in their order", () => {
    const shown = shownParts(api, [part("task"), part("hidden", false), part("signed in")]);
    render(<BrowserScreen api={api} shown={shown} />);
    expect([...page.getByTestId("screen-browser").children].map((child) => child.textContent)).toEqual(["task", "signed in"]);
  });

  it("the entry is second, after Chat, with the globe, and its list is there only while the screen is open", () => {
    const shown: ScreenDefinition = { ...screen, ...browserNav([part("task")]), NavList: () => <TabList api={api} /> };
    const inOrder = [...SCREENS.filter((s) => s.id !== "browser" && s.nav !== undefined), shown].sort((a, b) => (a.nav?.order ?? 0) - (b.nav?.order ?? 0));
    const { rerender } = render(<Sidebar screens={inOrder} currentId="browser" onGo={() => undefined} />);
    const nav = within(page.getByRole("navigation", { name: "Screens" }));
    const entries = nav.getAllByRole("button");
    expect(entries.slice(0, 4).map((b) => b.querySelector(".nav-text")?.textContent)).toEqual(["Chat", "Browser", "Wright", "Team"]);
    expect(entries[1]?.getAttribute("aria-current")).toBe("page");
    expect(entries[1]?.querySelector("svg")).not.toBeNull();
    expect(nav.getByRole("list", { name: "Tabs" })).toBeTruthy();
    rerender(<Sidebar screens={inOrder} currentId="chat" onGo={() => undefined} />);
    expect(nav.queryByRole("list", { name: "Tabs" })).toBeNull();
    expect(NAV_GLYPHS["browser"]).toBeDefined();
    expect(placeName("#/browser")).toBe("Browser");
  });
});

describe("the four states", () => {
  it("nobody may browse: says so, and both buttons only lead to Team", async () => {
    const fake = kernel([], { wright: "off", scout: "off" });
    render(<TaskBody api={fake.bridge} />);
    fireEvent.click(await page.findByRole("button", { name: "Let Wright use it" }));
    expect(window.location.hash).toBe("#/team/wright/browser");
    fireEvent.click(page.getByRole("button", { name: "Choose in Team" }));
    expect(window.location.hash).toBe("#/team");
    expect(fake.requests.filter(({ req }) => req.method !== "GET")).toEqual([]);
  });

  it("doesn't say nobody may while one member's setting can't be read", async () => {
    const fake = kernel([], { wright: "off", scout: "off" });
    fake.route("GET /agents/:id/edit", (req) => (req.params?.id === "scout" ? { ok: false, status: 500, body: { error: "internal" } } : ok({ values: { browser: null } })));
    render(<TaskBody api={fake.bridge} />);
    expect(await page.findByTestId("browser-idle")).toBeTruthy();
    expect(page.queryByTestId("browser-off")).toBeNull();
  });

  it("says why who may browse can't be shown when the team can't be read, until it can", async () => {
    const fake = kernel([]);
    const own = { get: async () => ({ tabs: [], open: null, keyboard: false }), act: vi.fn(async () => undefined), onState: () => () => undefined };
    let refuses = true;
    fake.route("GET /agents", () => (refuses ? { ok: false, status: 500, body: { error: "internal" } } : ok({ agents: [{ id: "wright", display_name: "Wright" }] })));
    const api = { ...fake.bridge, ownTabs: own } as unknown as StudioBridge;
    render(<TaskBody api={api} />);
    expect((await page.findByText(/Who may browse can't be shown\./)).textContent).not.toBe("Who may browse can't be shown. ");
    expect(page.queryByText("Reading who may browse…")).toBeNull();
    fireEvent.click(page.getByRole("button", { name: "New tab" }));
    expect(own.act).toHaveBeenCalledWith({ do: "new" });
    refuses = false;
    liveStoreFor(api).refetch("agents");
    expect(await page.findByTestId("browser-idle", {}, { timeout: 4_000 })).toBeTruthy();
    expect(page.queryByText(/Who may browse can't be shown/)).toBeNull();
  });

  it("idle: one crew member may, so it says how to ask", async () => {
    render(<TaskBody api={kernel([], { wright: "off", scout: "public" }).bridge} />);
    expect((await page.findByTestId("browser-idle")).textContent).toContain("Ask in Chat");
    expect(page.queryByTestId("browser-off")).toBeNull();
  });

  it("at work: the row says who reads what, and the steps are there as plain text", async () => {
    const { bridge: api } = kernel([task()]);
    const { container } = render(
      <>
        <BrowserRow api={api} />
        <TaskBody api={api} />
      </>,
    );
    const row = page.getByTestId("browser-row");
    await waitFor(() => expect(row.textContent).toContain("Wright is readingtidewater.example/news/winter-sailings"));
    expect(within(row).getByRole("heading", { level: 1 }).textContent).toBe("Browser");
    const steps = page.getByRole("region", { name: "What it did" });
    expect([...steps.querySelectorAll("li span")].map((s) => s.textContent)).toEqual(["Opened tidewater.example", "Scrolled down", "Opened tidewater.example/news/winter-sailings"]);
    expect(steps.textContent).toContain("2 pages of 20 allowed for this task");
    expect(container.querySelector("a")).toBeNull();
    expect(page.queryByRole("button", { name: "Start again" })).toBeNull();
  });

  it("finished: says the answer is in Chat, with no Stop and no Start again", async () => {
    const { bridge: api } = kernel([task({ status: "done", outcome: "reported", ended_at: at })]);
    render(
      <>
        <BrowserRow api={api} />
        <TaskBody api={api} />
      </>,
    );
    fireEvent.click(await page.findByRole("button", { name: "See the answer" }));
    expect(window.location.hash).toBe("#/chat");
    expect(page.queryByRole("button", { name: /Stop|Start again/ })).toBeNull();
  });

  it("cut off: one press of Start again sends the owner's message once more, and only once", async () => {
    const fake = kernel([task({ id: 11, status: "lost", outcome: "studio_stopped", ended_at: at })]);
    let answer: () => void = () => undefined;
    fake.route("POST /ask", () => new Promise((done) => (answer = () => done(ok({ message_id: 60, queue_id: 60 })))));
    const { unmount } = render(<TaskBody api={fake.bridge} />);
    fireEvent.click(await page.findByRole("button", { name: "Start again" }));
    fireEvent.click(await page.findByRole("button", { name: "Sending…" }));
    await act(async () => answer());
    expect(await page.findByText("Your message was sent to Wright again. The answer comes in Chat.")).toBeTruthy();
    expect(fake.requestsTo("POST /ask").map(({ req }) => req.body)).toEqual([{ text: "When do the winter boats run?", agent: "wright" }]);
    expect(window.location.hash).toBe("#/browser");
    // Leaving the screen and coming back doesn't offer it a second time.
    unmount();
    render(<TaskBody api={fake.bridge} />);
    await page.findByRole("region", { name: "What it did" });
    expect(page.queryByRole("button", { name: "Start again" })).toBeNull();
  });

  it("Start again keeps to the conversation or the project the message had", async () => {
    const fake = kernel([task({ id: 12, status: "stopped", outcome: "owner", ended_at: at })]);
    fake.route("POST /ask", () => ok({ message_id: 60, queue_id: 60 }));
    fake.asked = { ...ASKED, continues: 41, workspace: "/work/boats" };
    const first = render(<TaskBody api={fake.bridge} />);
    fireEvent.click(await page.findByRole("button", { name: "Start again" }));
    await page.findByText(/^Your message was sent/);
    first.unmount();
    const other = kernel([task({ id: 13, agent: "scout", status: "stopped", outcome: "owner", ended_at: at })]);
    other.route("POST /ask", () => ok({ message_id: 61, queue_id: 61 }));
    other.asked = { ...ASKED, workspace: "/work/boats" };
    render(<TaskBody api={other.bridge} />);
    fireEvent.click(await page.findByRole("button", { name: "Start again" }));
    await page.findByText(/^Your message was sent/);
    expect([...fake.requestsTo("POST /ask"), ...other.requestsTo("POST /ask")].map(({ req }) => req.body)).toEqual([
      { text: ASKED.text, agent: "wright", continues: 41 },
      { text: ASKED.text, agent: "scout", workspace: "/work/boats" },
    ]);
  });

  it("Start again that fails says so and can be pressed again", async () => {
    const fake = kernel([task({ id: 14, status: "stopped", outcome: "owner", ended_at: at })]);
    fake.route("POST /ask", () => ({ ok: false, status: 409, body: { error: "agent_off" } }));
    render(<TaskBody api={fake.bridge} />);
    fireEvent.click(await page.findByRole("button", { name: "Start again" }));
    await waitFor(() => expect(menubarActions.getSnapshot().toasts.at(-1)?.title).toBe("Your message wasn't sent again."));
    expect(page.getByRole("button", { name: "Start again" })).toBeTruthy();
  });

  it("a message that wasn't typed here is never sent by the press: its words go in the message box", async () => {
    const fake = kernel([task({ status: "lost", outcome: "studio_stopped", ended_at: at })]);
    fake.asked = { ...ASKED, typed: false };
    writeDraft("chat:wright", "Also:");
    render(<TaskBody api={fake.bridge} />);
    fireEvent.click(await page.findByRole("button", { name: "Start again" }));
    expect(readDraft("chat:wright")).toBe("Also:\nWhen do the winter boats run?");
    expect(window.location.hash).toBe("#/chat");
    expect(fake.requests.filter(({ req }) => req.method !== "GET")).toEqual([]);
  });
});

describe("Stop", () => {
  it("is on the bottom bar of every screen, and stops that task once however often it is pressed", async () => {
    const fake = kernel([task({ id: 9, agent: "scout" })], { wright: "off", scout: "public" });
    let answer: () => void = () => undefined;
    fake.route("POST /browser/tasks/:id/stop", () => new Promise((done) => (answer = () => done(ok({ stopped: true })))));
    render(
      <>
        <BrowserRow api={fake.bridge} />
        <DockSign api={fake.bridge} />
      </>,
    );
    const bar = within(await page.findByRole("group", { name: "Studio's browser" }));
    await waitFor(() => expect(bar.getByText("Scout is using the browser")).toBeTruthy());
    fireEvent.click(bar.getByRole("button", { name: "Stop the browser task" }));
    fireEvent.click(await within(page.getByTestId("browser-row")).findByRole("button", { name: "Stopping…" }));
    expect(fake.requestsTo("POST /browser/tasks/:id/stop").map(({ req }) => req.params)).toEqual([{ id: 9 }]);
    fake.tasks = [task({ id: 9, agent: "scout", status: "stopped", outcome: "owner", ended_at: at })];
    await act(async () => answer());
    await waitFor(() => expect(page.queryByRole("group", { name: "Studio's browser" })).toBeNull());
    expect(page.getByTestId("browser-said").textContent).toBe("Scout stopped using the browser.");
  });

  it("that fails says so, and the task is still shown as working", async () => {
    const fake = kernel([task()]);
    fake.route("POST /browser/tasks/:id/stop", () => ({ ok: false, status: 500, body: { error: "internal" } }));
    render(<DockSign api={fake.bridge} />);
    fireEvent.click(await page.findByRole("button", { name: "Stop the browser task" }));
    await waitFor(() => expect(menubarActions.getSnapshot().toasts.at(-1)?.title).toMatch(/^The browser task/));
    expect(page.getByRole("button", { name: "Stop the browser task" }).textContent).toBe("Stop");
    expect(page.getByTestId("browser-said").textContent).toBe("");
  });
});

describe("the words", () => {
  it("each step, each end, and the page it is on", () => {
    expect(stepText(step("refused", "https://walled.example/in", "site-not-allowed"))).toBe("Didn't open walled.example/in: the site's rules don't allow it");
    expect(stepText(step("refused", null, "something-new"))).toBe("A page wasn't opened");
    expect(pageNow([...STEPS, step("refused", "https://walled.example/"), step("scrolled", null)])).toBe("tidewater.example/news/winter-sailings");
    expect(pageNow([])).toBeUndefined();
    expect(endedText(task({ status: "stopped", outcome: "owner" }))).toBe("You stopped this");
    expect(endedText(task({ status: "failed", outcome: "toString" }))).toBe("It failed and gave no report");
  });
});

describe("the page in the window", () => {
  const RUN = [task()];
  /** A main process that shows the page wherever it is told to, once `opened`. */
  function shows(fake: FakeBridge, { can = true, waits = false, start }: { can?: boolean; waits?: boolean; start?: "window" } = {}) {
    const placed: (WindowPlace | null)[] = [];
    const listeners = new Set<(address: string | null) => void>();
    const answers: string[] = [];
    let ask = (): void => undefined;
    fake.bridge.browser = {
      can: async () => can,
      place: async (place) => (placed.push(place), place !== null),
      onShown: (listener) => (listeners.add(listener), () => void listeners.delete(listener)),
    };
    fake.bridge.quit = { waits: async () => waits, onAsked: (listener) => ((ask = listener), () => undefined), answer: async (how) => void answers.push(how) };
    if (start !== undefined) fake.prefsState = { ...fake.prefsState, browserTasks: start };
    return { placed, answers, shown: (address: string | null) => act(() => listeners.forEach((listener) => listener(address))), quit: () => act(() => ask()) };
  }
  function Everything({ api }: { readonly api: FakeBridge["bridge"] }) {
    return (
      <>
        <BrowserRow api={api} />
        <div className="content">
          <TaskBody api={api} />
        </div>
        <DockSign api={api} />
      </>
    );
  }
  const BOX = { left: 240, top: 40, right: 1000, bottom: 700, x: 240, y: 40, width: 760, height: 660 } as DOMRect;
  const real = Element.prototype.getBoundingClientRect;
  beforeEach(() => void (Element.prototype.getBoundingClientRect = () => BOX));
  afterEach(() => void (Element.prototype.getBoundingClientRect = real));
  const row = () => within(page.getByTestId("browser-row"));

  it("starts in the background; Show it brings it, and Move to background takes it away again", async () => {
    const fake = kernel(RUN);
    const { placed } = shows(fake);
    render(<Everything api={fake.bridge} />);
    fireEvent.click(await row().findByRole("button", { name: "Show it" }));
    await waitFor(() => expect(placed).toEqual([{ x: 240, y: 40, width: 760, height: 660 }]));
    await waitFor(() => expect(page.queryByText("Opening the page…")).toBeNull());
    expect(page.queryByTestId("browser-task")).toBeNull();
    fireEvent.click(row().getByRole("button", { name: "Move to background" }));
    expect(placed.at(-1)).toBeNull();
    expect(await page.findByTestId("browser-task")).toBeTruthy();
    expect(row().getByRole("button", { name: "Show it" })).toBeTruthy();
  });

  it("What it did takes the page's place and gives it back", async () => {
    const fake = kernel(RUN);
    const { placed } = shows(fake);
    render(<Everything api={fake.bridge} />);
    fireEvent.click(await row().findByRole("button", { name: "Show it" }));
    const list = row().getByRole("button", { name: "What it did" });
    fireEvent.click(list);
    expect(list.getAttribute("aria-pressed")).toBe("true");
    expect(placed.at(-1)).toBeNull();
    expect(await page.findByRole("region", { name: "What it did" })).toBeTruthy();
    fireEvent.click(list);
    await waitFor(() => expect(placed.at(-1)).not.toBeNull());
  });

  it("stays where it is while the owner is asked something over it", async () => {
    const fake = kernel(RUN);
    const { placed, answers, quit } = shows(fake);
    render(<Everything api={fake.bridge} />);
    fireEvent.click(await row().findByRole("button", { name: "Show it" }));
    await waitFor(() => expect(placed).toHaveLength(1));
    quit();
    const card = page.getByRole("alertdialog", { name: "A browser task is still working" });
    expect(within(card).getAllByRole("button").map((b) => b.textContent)).toEqual(["Close the window", "Quit anyway", "Cancel"]);
    // Longer than the box is looked at again.
    await act(async () => void (await new Promise((done) => setTimeout(done, 250))));
    expect(placed).toHaveLength(1);
    expect(page.getByTestId("browser-live").dataset.there).toBe("");
    fireEvent.click(within(card).getByRole("button", { name: "Cancel" }));
    expect(answers).toEqual(["cancel"]);
    expect(page.queryByRole("alertdialog")).toBeNull();
  });

  it("names the page that is really there, also when it moved itself", async () => {
    const fake = kernel(RUN);
    const { shown } = shows(fake);
    render(<Everything api={fake.bridge} />);
    fireEvent.click(await row().findByRole("button", { name: "Show it" }));
    await page.findByTestId("browser-live");
    shown("https://elsewhere.example/in");
    expect(row().getByText("elsewhere.example/in")).toBeTruthy();
    fireEvent.click(row().getByRole("button", { name: "Move to background" }));
    expect(row().queryByText("elsewhere.example/in")).toBeNull();
  });

  it("asks about quitting in a window that opened after the question", async () => {
    const fake = kernel(RUN);
    shows(fake, { waits: true });
    render(<Everything api={fake.bridge} />);
    expect(await page.findByRole("alertdialog", { name: "A browser task is still working" })).toBeTruthy();
  });

  it("has no control where the page can't be shown, and never asks for it", async () => {
    const fake = kernel(RUN);
    const { placed } = shows(fake, { can: false, start: "window" });
    window.location.hash = "#/chat";
    render(<Everything api={fake.bridge} />);
    expect(await page.findByTestId("browser-task")).toBeTruthy();
    await act(async () => void (await new Promise((done) => setTimeout(done, 20))));
    expect(row().getAllByRole("button").map((b) => b.textContent)).toEqual(["Stop"]);
    expect(placed).toEqual([]);
    expect(window.location.hash).toBe("#/chat");
  });

  it("set to start in the window: from Chat the window goes to it, but not while the owner is typing or is elsewhere", async () => {
    for (const [hash, typing, goes] of [["#/chat", "", true], ["#/chat", "half a sent", false], ["#/team", "", false]] as const) {
      window.location.hash = hash;
      const fake = kernel(RUN);
      const { placed } = shows(fake, { start: "window" });
      const { unmount } = render(
        <>
          <input aria-label="box" defaultValue={typing} />
          <Everything api={fake.bridge} />
        </>,
      );
      page.getByLabelText("box").focus();
      await row().findByRole("button", { name: "Move to background" });
      expect(window.location.hash).toBe(goes ? "#/browser" : hash);
      await waitFor(() => expect(placed).toHaveLength(1));
      unmount();
    }
  });

  it("the globe opens the page from any screen, also when pressed before the window knows the task", async () => {
    const fake = kernel(RUN);
    shows(fake);
    window.location.hash = "#/team";
    const { unmount } = render(<Everything api={fake.bridge} />);
    fireEvent.click(await page.findByRole("button", { name: "Wright is using the browser" }));
    expect(window.location.hash).toBe("#/browser");
    expect(await row().findByRole("button", { name: "Move to background" })).toBeTruthy();
    unmount();
    openBrowser(fake.bridge, undefined);
    render(<Everything api={fake.bridge} />);
    expect(await row().findByRole("button", { name: "Move to background" })).toBeTruthy();
  });

  it("goes to Wright's tab, whichever of the owner's was open", () => {
    const fake = kernel(RUN);
    const acts: unknown[] = [];
    fake.bridge.ownTabs = { get: async () => ({ tabs: [], open: null, keyboard: false }), act: async (action) => void acts.push(action), place: async () => false, onState: () => () => undefined };
    openBrowser(fake.bridge, 7);
    expect(acts).toEqual([{ do: "wright" }]);
    expect(window.location.hash).toBe("#/browser");
  });

  it("stays inside the content's area when something above pushes it down", () => {
    const at = (el: Element, rect: Partial<DOMRect>) => (el.getBoundingClientRect = () => rect as DOMRect);
    const content = document.createElement("div");
    content.className = "content";
    const box = content.appendChild(document.createElement("div"));
    at(content, { left: 200, top: 40, right: 1000, bottom: 700 });
    at(box, { left: 200, top: 100, right: 1000, bottom: 760 });
    expect(placeOf(box)).toEqual({ x: 200, y: 100, width: 800, height: 600 });
    at(box, { left: 200, top: 700, right: 1000, bottom: 1_360 });
    expect(placeOf(box)).toBeNull();
  });
});

describe("a task that reads the text of a page the owner sent (D299)", () => {
  const reads = (fields: Partial<BrowserTask> = {}): BrowserTask => task({ task: "When is it open? (the text of a page on harbourbooks.example)", limits: { pages: 0, tokens: 200_000, pause_seconds: 0, minutes: 10 }, pages: 0, ...fields });

  it("says so in the row and offers Stop, but no page to show and no steps", async () => {
    const fake = kernel([reads()], { wright: "public" }, []);
    render(
      <>
        <BrowserRow api={fake.bridge} />
        <TaskBody api={fake.bridge} />
      </>,
    );
    expect(await page.findByText("The text of a page you sent")).toBeTruthy();
    expect(page.getByTestId("browser-row").textContent).toContain("Wright is reading");
    expect(page.getByRole("button", { name: "Stop" })).toBeTruthy();
    expect(page.queryByRole("button", { name: "Show it" })).toBeNull();
    expect(page.queryByRole("region", { name: "What it did" })).toBeNull();
    expect(document.body.textContent).not.toContain("0 pages");
  });

  it("says that it is a drawing where the owner sent only that (D306)", () => {
    expect(sentText({ task: "Better? (a drawing on a page on harbourbooks.example)" } as never)).toBe("Your drawing on a page");
    expect(sentText({ task: "Better? (a drawing on a page)" } as never)).toBe("Your drawing on a page");
  });
  it("in a sentence calls only the text of a page a page", () => {
    expect(["Hours? (the text of a page)", "Better? (parts of a page)", "Better? (a drawing on a page)"].map((task) => whatSent({ task } as never))).toEqual(["the page you sent", "what you sent", "what you sent"]);
  });
  it("says that it is parts of a page where the owner picked some (D302)", async () => {
    for (const named of [" on harbourbooks.example", ""]) {
      const fake = kernel([reads({ task: `Can it match? (parts of a page${named})` })], { wright: "public" }, []);
      const { unmount } = render(<BrowserRow api={fake.bridge} />);
      expect(await page.findByText("Parts of a page you sent")).toBeTruthy();
      unmount();
    }
  });

  it("afterwards says only what it used", async () => {
    const fake = kernel([reads({ status: "done", outcome: "reported", ended_at: at })], { wright: "public" }, []);
    render(<TaskBody api={fake.bridge} />);
    expect(await page.findByText("1,000 tokens used")).toBeTruthy();
    expect(page.queryByText("It opened no page.")).toBeNull();
  });
});
