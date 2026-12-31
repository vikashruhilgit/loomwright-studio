// @vitest-environment jsdom
// D326: the Automations page over a scriptable bridge: "Yours" with its switches, the way from a row to everything the
// two old screens did, the info cards, and an idea from text to a tested draft that only the owner's yes turns on.
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ApiRequest, ApiResult, Approval, ConnectorsResponse, PlaybookListing, PlaybookRun, RosterEntry, StudioBridge, Trigger } from "../../api/contract";
import { fakeBridge, ok } from "../../store/fake-bridge";
import type { FakeBridge } from "../../store/fake-bridge";
import { takeComposerHandoff } from "../chat/handoff";
import { agent, approval, playbook, trigger } from "../chat/testkit";
import { PLAYBOOKS_TEST_IDS } from "../playbooks/model";
import { SCHEDULES_TEST_IDS } from "../schedules/model";
import { screen as automations } from "./index";

interface Kernel {
  playbooks: PlaybookListing[];
  triggers: Trigger[];
  approvals: Approval[];
  agents: RosterEntry[];
  connectors: ConnectorsResponse;
  starts: string[];
  runs: Record<number, PlaybookRun[]>;
}

const refuse = (status: number, error: string, message: string): ApiResult<unknown> => ({ ok: false, status, body: { error, message } }) as ApiResult<unknown>;

function mount(given: Partial<Kernel> = {}, routes: Record<string, (req: ApiRequest) => ApiResult<unknown>> = {}): { readonly fake: FakeBridge; readonly kernel: Kernel } {
  const kernel: Kernel = { playbooks: [], triggers: [], approvals: [], agents: [agent("wright", { model: "claude-sonnet-5-6", connector_grants: {} })], connectors: { connectors: [], mcp_connections: [] }, starts: ["github.pulls"], runs: {}, ...given };
  const fake = fakeBridge();
  (window as unknown as { api?: StudioBridge }).api = fake.bridge;
  fake.route("GET /status", () => ok({ kernel: { version: "0", uptime_s: 1, pid: 1 } }));
  fake.route("GET /playbooks", () => ok({ playbooks: [...kernel.playbooks] }));
  fake.route("GET /triggers", () => ok({ triggers: [...kernel.triggers] }));
  fake.route("GET /approvals", () => ok({ approvals: [...kernel.approvals] }));
  fake.route("GET /agents", () => ok({ agents: [...kernel.agents] }));
  fake.route("GET /connectors", () => ok(kernel.connectors));
  fake.route("GET /automations/starts", () => ok({ sources: kernel.starts }));
  fake.route("GET /playbooks/:id/runs", (req) => ok({ runs: kernel.runs[Number(req.params?.id)] ?? [], next_before: null }));
  fake.route("GET /playbooks/:id/versions", () => ok({ versions: [] }));
  fake.route("GET /budget/usage", () => ok({ rows: [], limits: [], cap_state: [] }));
  fake.route("GET /schedule", () => ok({ entries: [] }));
  fake.route("GET /automations/history", () => ok({ rows: [], newest: null, next_before: null }));
  fake.route("POST /automations/drafts", (req) => {
    const body = req.body as { name: string; intent: string };
    const made = playbook(9, { slug: "made", name: body.name, intent: body.intent, status: "draft" });
    kernel.playbooks = [...kernel.playbooks, made];
    return ok({ playbook: made, created: true });
  });
  fake.route("POST /ask", () => ok({ message_id: 1, queue_id: 1 }));
  fake.route("POST /playbooks/:id/off", () => ok({}));
  fake.route("POST /playbooks/:id/archive", () => ok({ changed: true }));
  fake.route("POST /triggers/:id/off", () => ok({}));
  fake.route("POST /triggers/:id/on", () => ok({}));
  for (const [key, responder] of Object.entries(routes)) fake.route(key, responder);
  const Subtitle = automations.Subtitle!;
  render(
    <>
      <Subtitle />
      <automations.Component />
    </>,
  );
  return { fake, kernel };
}

const writes = (fake: FakeBridge): string[] => fake.requests.filter((r) => r.req.method !== "GET").map((r) => `${r.req.method} ${r.req.path}`);
const row = (id: string): Promise<HTMLElement> => waitFor(() => screen.getAllByTestId("automations-row").find((r) => r.dataset.row === id)!).then((el) => { expect(el).toBeTruthy(); return el; });
const tile = (id: string): HTMLElement => screen.getByTestId(`automations-idea-${id}`);
const openTile = (id: string): void => { fireEvent.click(within(tile(id)).getAllByRole("button")[0]!); };
const card = (): Promise<HTMLElement> => screen.findByRole("dialog");
const button = (el: HTMLElement, name: string): HTMLButtonElement => within(el).getByRole("button", { name: new RegExp(`^${name}`) }) as HTMLButtonElement;
const settle = (): Promise<void> => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const GMAIL: ConnectorsResponse = { connectors: [], mcp_connections: [{ kind: "gmail", status: "connected" } as never] };
const READS_MAIL = [agent("wright", { model: "claude-sonnet-5-6", connector_grants: { gmail: ["email_search"] } })];

beforeEach(async () => {
  window.location.hash = "#/automations";
  await settle();
  takeComposerHandoff("wright");
});
afterEach(async () => {
  cleanup();
  delete (window as unknown as { api?: StudioBridge }).api;
  window.location.hash = "";
  await settle();
});

describe("the screen", () => {
  it("is one row of the left bar; ⌘7 and ⌘8 open the two old screens' tabs, and it answers their addresses", () => {
    expect(automations.nav).toEqual({ label: "Automations", order: 7 });
    expect(automations.parts).toEqual([
      { id: "playbooks", title: "Playbooks", hash: "#/automations/playbooks", shortcut: "⌘7" },
      { id: "schedules", title: "Schedules & triggers", hash: "#/automations/schedules", shortcut: "⌘8" },
      { id: "history", title: "History", hash: "#/automations/history" },
    ]);
    expect(automations.formerly).toEqual(["playbooks", "schedules"]);
  });

  it("has four tabs, each a link, with how many there are, and says which one is open, also for a row's own page", async () => {
    mount({ playbooks: [playbook(1), playbook(2)], triggers: [trigger(5)] });
    const tabs = await screen.findByRole("navigation", { name: "Automations" });
    await waitFor(() => expect(within(tabs).getAllByRole("link").map((a) => a.textContent)).toEqual(["Overview", "Playbooks2", "Schedules & triggers1", "History"]));
    const open = (): (string | null)[] => within(tabs).getAllByRole("link").filter((a) => a.getAttribute("aria-current") === "page").map((a) => a.getAttribute("href"));
    expect(open()).toEqual(["#/automations"]);
    for (const [hash, tab] of [["#/playbooks", "playbooks"], ["#/schedules", "schedules"], ["#/automations/playbook/1", "playbooks"], ["#/automations/schedule/5", "schedules"], ["#/automations/history/3", "history"]]) {
      window.location.hash = hash!;
      await settle();
      expect(open()).toEqual([`#/automations/${tab}`]);
    }
  });

  it("an empty kernel shows no playbook: only ideas, all off, and nothing is written", async () => {
    const { fake } = mount();
    expect(await screen.findByTestId("automations-empty")).toBeTruthy();
    const switches = screen.getAllByRole("switch");
    expect(switches).toHaveLength(8);
    expect(switches.every((s) => s.getAttribute("aria-checked") === "false")).toBe(true);
    await settle();
    expect(writes(fake)).toEqual([]);
  });

  it("a failed read says so and offers to try again; it never reads as nothing", async () => {
    mount({}, { "GET /playbooks": () => refuse(500, "internal", "boom") });
    expect(await screen.findByTestId("automations-error")).toBeTruthy();
    expect(screen.queryByTestId("automations-empty")).toBeNull();
    expect((within(tile("morning-summary")).getByRole("switch") as HTMLButtonElement).disabled).toBe(true);
  });
});

describe("the box for Wright", () => {
  it("opens the chat with the words in it and sends nothing", async () => {
    const { fake } = mount();
    fireEvent.change(screen.getByLabelText("Tell Wright what should happen, and when"), { target: { value: " Tell me at six " } });
    fireEvent.submit(screen.getByLabelText("Tell Wright what should happen, and when").closest("form")!);
    expect(window.location.hash).toBe("#/chat");
    expect(takeComposerHandoff("wright")).toBe("Set up an automation: Tell me at six");
    expect(writes(fake)).toEqual([]);
  });
});

describe("Yours", () => {
  const mine = (): Partial<Kernel> => ({
    playbooks: [playbook(1, { name: "Review PRs", trigger_id: 5 }), playbook(2, { name: "Changelog", status: "draft" }), playbook(3, { name: "Scout's rounds", owning_agent: "scout", status: "disabled" }), playbook(4, { name: "Scout's mail", owning_agent: "scout" })],
    triggers: [trigger(5, { kind: "poll", spec: { source: "github.pulls", repos: ["acme/widgets"] }, playbook: "pb-1" }), trigger(6, { text: "Water the plants", kind: "once", spec: { at: "2026-01-01T09:00:00.000Z" } })],
    agents: [agent("wright", { model: "m" }), agent("scout")],
  });

  it("leaves out a start whose playbook is off, archived or gone, and doesn't count it as on; the tab still has it", async () => {
    const given = mine();
    const old = [trigger(7, { kind: "poll", spec: { source: "clickup.tasks" }, playbook: "pb-3" }), trigger(8, { kind: "poll", spec: { source: "clickup.tasks" }, playbook: "archived-one", text: "Old test" })];
    mount({ ...given, triggers: [...given.triggers!, ...old] });
    await row("trigger-6");
    expect(screen.getAllByTestId("automations-row").map((r) => r.dataset.row)).toEqual(["playbook-1", "playbook-4", "trigger-6"]);
    expect(screen.getByTestId("automations-count").textContent).toBe("7 automations · 3 on");
    window.location.hash = "#/automations/schedules";
    expect(await screen.findByRole("switch", { name: "Old test trigger is on" })).toBeTruthy();
  });

  it("lists what works, in words, each with its switch, and first what waits for the owner's yes", async () => {
    mount({ ...mine(), approvals: [approval(3, { action: "kernel_playbook_enable", playbook: { id: 2, slug: "pb-2", name: "Changelog" } as never })] });
    expect((await row("playbook-1")).textContent).toContain("When a pull request changes in acme/widgets · Review PRs where I am requested");
    expect((await row("playbook-4")).textContent).toContain("Scout: ");
    expect((await row("trigger-6")).textContent).toContain("Water the plants");
    // The one that is off is in the Playbooks tab.
    expect(screen.getAllByTestId("automations-row").map((r) => r.dataset.row)).toEqual(["playbook-2", "playbook-1", "playbook-4", "trigger-6"]);
    expect(screen.getByRole("button", { name: "All playbooks, 4" })).toBeTruthy();
    expect(screen.getByRole("switch", { name: "Review PRs is on" })).toBeTruthy();
    expect(screen.getByRole("switch", { name: "Changelog is off" })).toBeTruthy();
    expect(screen.getByRole("switch", { name: "Water the plants is on" })).toBeTruthy();
    expect(screen.getByTestId("automations-count").textContent).toBe("5 automations · 3 on");
  });

  it("off is sent at once; on is never sent: it shows the approval that waits", async () => {
    const { fake } = mount({ ...mine(), approvals: [approval(3, { action: "kernel_playbook_enable", playbook: { id: 2, slug: "pb-2", name: "Changelog" } as never })] });
    await row("playbook-1");
    fireEvent.click(screen.getByRole("switch", { name: "Changelog is off" }));
    expect((await screen.findByTestId(PLAYBOOKS_TEST_IDS.turnOnLink)).getAttribute("href")).toBe("#/approvals");
    expect(writes(fake)).toEqual([]);
    fireEvent.click(screen.getByRole("switch", { name: "Review PRs is on" }));
    await waitFor(() => expect(writes(fake)).toEqual(["POST /playbooks/:id/off"]));
  });

  it("what is turned off here stays until the owner leaves the page", async () => {
    const { kernel } = mount(mine());
    await row("playbook-1");
    kernel.playbooks = kernel.playbooks.map((p) => (p.id === 1 ? { ...p, status: "disabled" } : p));
    fireEvent.click(screen.getByRole("switch", { name: "Review PRs is on" }));
    expect(await screen.findByRole("switch", { name: "Review PRs is off" })).toBeTruthy();
  });

  it("a start's switch uses its own route, and one whose moment has passed asks before it fires", async () => {
    const past = trigger(6, { text: "Water the plants", kind: "once", enabled: false });
    const { fake } = mount({ triggers: [past] }, { "POST /triggers/:id/on": (req) => (req.body === undefined ? refuse(409, "needs_confirmation", "past") : ok({})) });
    window.location.hash = "#/automations/schedules";
    fireEvent.click(await screen.findByRole("switch", { name: "Water the plants trigger is off" }));
    fireEvent.click(button(await card(), "Turn on and fire now"));
    await waitFor(() => expect(fake.requestsTo("POST /triggers/:id/on").map((r) => r.req.body)).toEqual([undefined, { confirm: true }]));
  });

  it("a row opens that playbook's own page with everything it had, and up goes to its row in the Playbooks tab", async () => {
    mount(mine());
    fireEvent.click(within(await row("playbook-1")).getByRole("button"));
    await settle();
    const detail = await screen.findByTestId(PLAYBOOKS_TEST_IDS.detail);
    expect(window.location.hash).toBe("#/automations/playbook/1");
    for (const id of [PLAYBOOKS_TEST_IDS.editEnglish, PLAYBOOKS_TEST_IDS.editFields, PLAYBOOKS_TEST_IDS.history, PLAYBOOKS_TEST_IDS.schedulesLink]) expect(within(detail).getByTestId(id), id).toBeTruthy();
    for (const name of [/^Run now/, /^Archive/]) expect(within(detail).getByRole("button", { name })).toBeTruthy();
    expect(within(detail).getByRole("switch", { name: "Review PRs is on" })).toBeTruthy();
    fireEvent.click(within(detail).getByRole("button", { name: "Playbooks" }));
    await settle();
    expect(window.location.hash).toBe("#/automations/playbooks");
    await waitFor(() => expect((document.activeElement as HTMLElement).dataset.pbOpen).toBe("1"));
  });

  it("a page opened from further down starts at its top", async () => {
    mount(mine());
    const opener = within(await row("playbook-1")).getByRole("button");
    const scroller = opener.closest(".auto-page")!.parentElement!;
    scroller.classList.add("content");
    scroller.scrollTop = 400;
    fireEvent.click(opener);
    await settle();
    await screen.findByTestId(PLAYBOOKS_TEST_IDS.detail);
    expect(scroller.scrollTop).toBe(0);
  });

  it("archiving one from its page goes up to the list and says what happened", async () => {
    mount(mine());
    fireEvent.click(within(await row("playbook-1")).getByRole("button"));
    await settle();
    fireEvent.click(within(await screen.findByTestId(PLAYBOOKS_TEST_IDS.detail)).getByRole("button", { name: /^Archive/ }));
    expect((await screen.findByText(/Review PRs was archived/)).textContent).toContain("its versions and runs kept");
    expect(window.location.hash).toBe("#/automations/playbooks");
  });

  it("a start's row opens its page, and the tabs hold all there was on the old screens", async () => {
    mount(mine());
    fireEvent.click(within(await row("trigger-6")).getByRole("button"));
    await settle();
    expect((await screen.findByTestId(SCHEDULES_TEST_IDS.detailName)).textContent).toContain("Water the plants");
    fireEvent.click(within(screen.getByRole("navigation", { name: "Breadcrumb" })).getByRole("button", { name: "Schedules & triggers" }));
    await settle();
    expect(await screen.findByTestId(SCHEDULES_TEST_IDS.triggers)).toBeTruthy();
    expect(screen.getByTestId(SCHEDULES_TEST_IDS.timelineEmpty)).toBeTruthy();
    window.location.hash = "#/automations";
    await row("trigger-6");
    fireEvent.click(screen.getByRole("button", { name: "All playbooks, 4" }));
    await settle();
    const table = await screen.findByTestId(PLAYBOOKS_TEST_IDS.list);
    expect(within(table).getAllByRole("columnheader").map((h) => h.textContent)).toEqual(["Playbook", "Trigger", "Dedupe key", "Priority", "Model", "Mode", "Last run", "Tokens today", "On"]);
    expect(screen.getByTestId("pb-show-archived")).toBeTruthy();
  });

  it("the Playbooks tab is searched and filtered: on, off, needs you", async () => {
    mount({ ...mine(), runs: { 4: [{ id: 1, playbook: 4, version: 1, kind: "fire", status: "failed", item_ref: null, item_revision: null, tokens: null, session: 7, started: "2026-12-30T08:00:00Z", ended: "2026-12-30T08:01:00Z" }] } });
    window.location.hash = "#/automations/playbooks";
    await screen.findByTestId(PLAYBOOKS_TEST_IDS.list);
    const shown = (): (string | undefined)[] => [...document.querySelectorAll<HTMLElement>("[data-pb-open]")].map((b) => b.dataset.pbOpen);
    expect(screen.getByTestId("playbooks-foot").textContent).toBe("4 playbooks. Press one for what it does, its limits, versions and runs.");
    fireEvent.click(screen.getByRole("button", { name: "On" }));
    expect(shown()).toEqual(["1", "4"]);
    fireEvent.click(screen.getByRole("button", { name: "Off" }));
    expect(shown()).toEqual(["2", "3"]);
    fireEvent.click(screen.getByRole("button", { name: "Needs you" }));
    await waitFor(() => expect(shown()).toEqual(["2", "4"]));
    fireEvent.click(screen.getByRole("button", { name: "All" }));
    fireEvent.change(screen.getByRole("searchbox", { name: "Find a playbook" }), { target: { value: "scout" } });
    expect(shown()).toEqual(["3", "4"]);
    expect(screen.getByTestId("playbooks-foot").textContent).toContain("2 of 4 playbooks.");
  });

  it("a playbook's runs each lead to their session, and the older ones are there on request", async () => {
    const runs = Array.from({ length: 12 }, (_, i): PlaybookRun => ({ id: 20 - i, playbook: 1, version: 1, kind: "fire", status: "completed", item_ref: null, item_revision: null, tokens: 5, session: 100 + i, started: "2026-12-30T08:00:00Z", ended: "2026-12-30T08:01:00Z" }));
    mount({ ...mine(), runs: { 1: runs } });
    window.location.hash = "#/automations/playbook/1";
    const list = await screen.findByTestId(PLAYBOOKS_TEST_IDS.runs);
    await waitFor(() => expect(within(list).getAllByTestId(PLAYBOOKS_TEST_IDS.run)).toHaveLength(10));
    expect(within(list).getByRole("link", { name: "Open session #100" }).getAttribute("href")).toBe("#/sessions/100");
    fireEvent.click(within(list).getByRole("button", { name: "Show 2 older" }));
    expect(within(list).getAllByTestId(PLAYBOOKS_TEST_IDS.run)).toHaveLength(12);
  });

  it("J and K move between the rows", async () => {
    mount(mine());
    const first = within(await row("playbook-1")).getByRole("button");
    first.focus();
    fireEvent.keyDown(first, { key: "j" });
    expect((document.activeElement as HTMLElement).dataset.autoOpen).toBe("playbook-4");
    fireEvent.keyDown(document.activeElement!, { key: "k" });
    expect(document.activeElement).toBe(first);
  });
});

describe("what can start one", () => {
  it("each opens its card; one that starts nothing yet says so before anything else, and Escape gives the focus back", async () => {
    mount();
    await screen.findAllByText("Not by itself yet");
    const kind = screen.getByTestId("automations-kind-message");
    kind.focus();
    fireEvent.click(kind);
    const open = await card();
    expect(open.querySelector("p")?.textContent).toBe("A message or an email can't start anything by itself yet.");
    expect(within(open).getAllByRole("listitem").length).toBeGreaterThan(1);
    expect(button(open, "Open Integrations")).toBeTruthy();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(kind);
  });

  it("Try this example fills the box and sends nothing", async () => {
    const { fake } = mount();
    fireEvent.click(screen.getByTestId("automations-kind-time"));
    fireEvent.click(button(await card(), "Try this example"));
    const box = screen.getByLabelText("Tell Wright what should happen, and when") as HTMLInputElement;
    expect(box.value).toContain("Every workday at 18:00");
    expect(document.activeElement).toBe(box);
    expect(writes(fake)).toEqual([]);
  });
});

describe("the ideas", () => {
  it("opening one writes nothing; Switch on makes the draft the card showed, then asks for its test and its enable", async () => {
    const { fake } = mount();
    await settle();
    fireEvent.click(within(tile("evening-wrap-up")).getByRole("switch"));
    const open = await card();
    expect(open.textContent).toContain("Wright tests it once first");
    expect((within(open).getByLabelText("Your chats, tasks and runs in Studio") as HTMLInputElement).checked).toBe(true);
    expect((within(open).getByLabelText("Slack") as HTMLInputElement).disabled).toBe(true);
    expect(writes(fake)).toEqual([]);
    fireEvent.change(within(open).getByLabelText("Time"), { target: { value: "17:30" } });
    fireEvent.change(within(open).getByLabelText("Anything else?"), { target: { value: "Three lines" } });
    fireEvent.click(button(open, "Switch on"));
    await waitFor(() => expect(writes(fake)).toEqual(["POST /automations/drafts", "POST /ask"]));
    expect(fake.requestsTo("POST /automations/drafts")[0]?.req.body).toMatchObject({ name: "Evening wrap-up", cron: "30 17 * * 1-5", model: "claude-sonnet-5-6", token_limit: 200_000, intent: expect.stringContaining("The owner adds: Three lines") });
    expect(fake.requestsTo("POST /ask")[0]?.req.body).toEqual({ agent: "wright", text: "About playbook 9 (made): please run its dry run, then ask for its enable." });
    expect((await screen.findByTestId("automations-notice")).textContent).toContain("Then you get one card to approve");
    // It is a playbook of the owner's now, still off.
    expect(await row("playbook-9")).toBeTruthy();
    expect(screen.getByRole("switch", { name: "Evening wrap-up is off" }).getAttribute("aria-checked")).toBe("false");
  });

  it("Test it first asks for the test alone", async () => {
    const { fake } = mount();
    await settle();
    openTile("something-is-stuck");
    fireEvent.click(button(await card(), "Test it first"));
    await waitFor(() => expect(fake.requestsTo("POST /ask")).toHaveLength(1));
    expect((fake.requestsTo("POST /ask")[0]?.req.body as { text: string }).text).toContain("Don't ask for its enable yet.");
  });

  it("a refused draft stays on the card; a test that didn't start is said, with what to press", async () => {
    mount({}, { "POST /automations/drafts": () => refuse(400, "invalid_input", "no such zone") });
    await settle();
    openTile("morning-summary");
    fireEvent.click(button(await card(), "Switch on"));
    expect((await within(await card()).findByRole("alert")).textContent).toContain("no such zone");
    cleanup();
    mount({}, { "POST /ask": () => refuse(503, "paused", "Studio is paused") });
    await settle();
    openTile("morning-summary");
    fireEvent.click(button(await card(), "Switch on"));
    const said = await screen.findByTestId("automations-notice");
    expect(said.dataset.tone).toBe("danger");
    expect(said.textContent).toContain("its test didn't start");
  });

  it("one that needs email can't be switched on without it, and says who may be missing", async () => {
    mount();
    await waitFor(() => expect(tile("important-email").textContent).toContain("Connect email first"));
    openTile("important-email");
    expect(button(await card(), "Open Integrations")).toBeTruthy();
    expect(within(await card()).queryByRole("button", { name: /^Switch on/ })).toBeNull();
    cleanup();
    mount({ connectors: GMAIL });
    await waitFor(() => expect(tile("important-email").textContent).toContain("Let Wright read it first"));
  });

  it("asks for what only the owner knows before it makes anything", async () => {
    const { fake } = mount({ connectors: GMAIL, agents: READS_MAIL });
    await settle();
    openTile("important-email");
    const open = await card();
    fireEvent.click(button(open, "Switch on"));
    expect(within(open).getByText("Fill this in first.")).toBeTruthy();
    expect(writes(fake)).toEqual([]);
    fireEvent.change(within(open).getByLabelText("Whose email matters?"), { target: { value: "my landlord" } });
    fireEvent.click(button(open, "Switch on"));
    await waitFor(() => expect(writes(fake)).toHaveLength(2));
    expect((fake.requestsTo("POST /automations/drafts")[0]?.req.body as { intent: string }).intent).toContain("my landlord");
  });

  it("nothing ticked, or no model for Wright, can't be switched on and says why", async () => {
    mount();
    await settle();
    openTile("evening-wrap-up");
    const open = await card();
    fireEvent.click(within(open).getByLabelText("Your chats, tasks and runs in Studio"));
    expect(button(open, "Switch on").disabled).toBe(true);
    expect(within(open).getByRole("status").textContent).toBe("Tick at least one thing it may read.");
    cleanup();
    mount({ agents: [agent("wright")] });
    await settle();
    openTile("evening-wrap-up");
    expect(within(await card()).getByRole("status").textContent).toContain("Choose Wright's model");
  });

  it("one that needs a start the kernel hasn't got offers nothing but Close; with it, Wright asks what is meant", async () => {
    mount();
    await waitFor(() => expect(tile("watch-a-page").textContent).toContain("Doesn't work yet"));
    openTile("watch-a-page");
    expect(within(await card()).getAllByRole("button")).toHaveLength(1);
    cleanup();
    const { fake } = mount({ starts: ["web.page"] });
    await settle();
    expect(tile("watch-a-page").textContent).not.toContain("Doesn't work yet");
    openTile("watch-a-page");
    fireEvent.click(button(await card(), "Ask Wright"));
    expect(takeComposerHandoff("wright")).toContain("web page");
    expect(writes(fake)).toEqual([]);
  });

  it("one that is on can be turned off from here, and one made but not on leads to its page", async () => {
    const { fake } = mount({ playbooks: [playbook(1, { name: "Morning summary" }), playbook(2, { name: "Weekly look back", status: "draft" })] });
    await row("playbook-1");
    fireEvent.click(within(tile("morning-summary")).getByRole("switch", { checked: true }));
    await waitFor(() => expect(writes(fake)).toEqual(["POST /playbooks/:id/off"]));
    await settle();
    fireEvent.click(within(tile("weekly-look-back")).getByRole("switch"));
    expect(window.location.hash).toBe("#/automations/playbook/2");
  });
});
