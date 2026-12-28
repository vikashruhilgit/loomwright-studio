// @vitest-environment jsdom
// The Browser screen (D230, D263): its frame, the one row, the four states, Stop, and the sign on the bottom bar.
import { act, cleanup, fireEvent, render, screen as page, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SCREENS, screenForHash } from "../../App";
import type { BrowserStep, BrowserTask } from "../../api/contract";
import { readDraft, writeDraft } from "../../shell/navigation";
import { NAV_GLYPHS, Sidebar } from "../../shell/Sidebar";
import { placeName } from "../../shell/place-name";
import { fakeBridge, ok } from "../../store/fake-bridge";
import type { FakeBridge } from "../../store/fake-bridge";
import { menubarActions } from "../menubar/MenubarHost";
import type { ScreenDefinition } from "../types";
import { DockSign } from "./DockSign";
import { BrowserScreen, browserNav, screen, shownParts } from "./index";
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
function kernel(tasks: BrowserTask[], access: Record<string, "off" | "public"> = { wright: "public" }, steps = STEPS): FakeBridge & { tasks: BrowserTask[] } {
  const fake = Object.assign(fakeBridge(), { tasks });
  const running = () => fake.tasks.find((t) => t.status === "running")?.id ?? null;
  fake.route("GET /browser/tasks", () => ok({ running: running(), tasks: fake.tasks }));
  fake.route("GET /browser/tasks/:id", () => ok({ task: { ...fake.tasks[0], report: null }, steps }));
  fake.route("GET /agents", () => ok({ agents: Object.keys(access).map((id) => ({ id, display_name: id === "wright" ? "Wright" : "Scout" })) }));
  fake.route("GET /agents/:id/edit", (req) => ok({ id: req.params?.id, version: "1", values: { browser: { access: access[String(req.params?.id)] } }, role: null, manages: [] }));
  fake.route("GET /messages", () => ok({ messages: [{ id: 41, from_agent: null, text: "When do the winter boats run?" }] }));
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

  it("cut off: Start again puts the owner's words in the message box and sends nothing", async () => {
    const fake = kernel([task({ status: "lost", outcome: "studio_stopped", ended_at: at })]);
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
