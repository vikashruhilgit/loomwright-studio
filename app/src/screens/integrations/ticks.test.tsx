// @vitest-environment jsdom
// The redesigned Integrations page (D205, `docs/design/mockups/integrations-redesign.html`): the first-time page, the grouped
// list, and the tick boxes of a Slack, ClickUp or Jira pane, over the scripted bridge of `test-support.tsx`. Invented data.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ApiRequest, McpConnection, RosterEntry } from "../../api/contract";
import { ok } from "../../store/fake-bridge";
import { IntegrationsView } from "./IntegrationsView";
import { INTEGRATIONS_TEST_IDS as IDS } from "./model";
import { UNREACHABLE, agent, connector, createKernel, deferred, emit, mountScreen, refused, requests } from "./test-support";
import type { Kernel } from "./test-support";
import { columnsFit } from "./ticks";

afterEach(() => {
  cleanup();
});

const SET = "POST /agents/:id/set";
const TELEGRAM_NONE = { token_stored: false, bot_username: null, paired: false, paired_at: null, text_mode: "full", status: null, poll: "no_token", pairing_until: null };

const READ = { id: "read", label: "Read channels and threads", changes: false, tools: ["slack_read_channel", "slack_read_thread"] };
const POST = { id: "post", label: "Post messages", changes: true, tools: ["slack_send_message"] };

function slackRow(overrides: Partial<McpConnection> = {}): McpConnection {
  return { kind: "slack", server_url: "https://slack.example.test/mcp", status: "connected", granted_tools: [...READ.tools, ...POST.tools, "slack_new_thing"], capabilities: [READ, POST], other_tools: ["slack_new_thing"], token_expiry: null, ...overrides };
}

const holding = (id: string, name: string, grants: RosterEntry["connector_grants"]): RosterEntry => ({ ...agent(id, name, []), connector_grants: grants });

interface Started {
  readonly kernel: Kernel;
  set: (req: ApiRequest) => unknown;
}

/** Slack's pane over `roster`; each accepted tick changes the roster, as the kernel does. */
async function slack(roster: RosterEntry[], row: McpConnection = slackRow()): Promise<Started> {
  const kernel = createKernel({ roster, connectors: () => ok({ connectors: [], mcp_connections: [row] }) });
  const started: Started = {
    kernel,
    set: (req) => {
      const value = String((req.body as { value: string }).value).slice("slack:".length);
      const id = String(req.params?.["id"]);
      kernel.roster = kernel.roster.map((a) => (a.id === id ? { ...a, connector_grants: { slack: value === "none" ? [] : value.split(",") } } : a));
      return ok({});
    },
  };
  kernel.fake.route(SET, (req) => started.set(req) as ReturnType<typeof ok>);
  await mountScreen(kernel);
  await waitFor(() => expect(screen.getByTestId(IDS.mcpTicks)).toBeTruthy());
  return started;
}

const box = (id: string, capability: string): HTMLInputElement => {
  const found = screen.getAllByTestId(IDS.mcpTick).find((el) => el.getAttribute("data-agent-id") === id && el.getAttribute("data-capability") === capability);
  if (found === undefined) throw new Error(`no box for ${id} ${capability}`);
  return found as HTMLInputElement;
};
const boxState = (id: string, capability: string) => box(id, capability).getAttribute("data-state");
const sent = (kernel: Kernel) => requests(kernel, SET).map((req) => [req.params?.["id"], req.body]);
const say = () => screen.getByTestId(IDS.mcpSay).textContent;

describe("the first-time page", () => {
  const firstTime = (telegram: unknown) => {
    const kernel = createKernel({ connectors: () => ok({ connectors: [], mcp_connections: [] }) });
    kernel.fake.route("GET /gateway/telegram", () => telegram as ReturnType<typeof ok>);
    kernel.fake.route("GET /gateway", () => ok({ settings: { remote: false } }));
    render(<IntegrationsView api={kernel.fake.bridge} registry={kernel.registry} />);
    return kernel;
  };

  it("offers all six when nothing is connected, and a button opens that service's pane without connecting it", async () => {
    const kernel = firstTime(ok({ telegram: TELEGRAM_NONE }));
    const page = await screen.findByTestId(IDS.first);
    expect(page.textContent).toContain("All of this is optional. Studio works without any of it.");
    expect(screen.getAllByTestId(IDS.firstConnect).map((el) => el.getAttribute("data-kind"))).toEqual(["github", "gmail", "google_calendar", "slack", "clickup", "jira", "telegram"]);
    expect(screen.getByTestId(IDS.count).textContent).toBe("Nothing connected yet");
    expect(screen.queryByTestId(IDS.list)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Connect Slack" }));
    expect(screen.queryByTestId(IDS.first)).toBeNull();
    expect(screen.getByTestId(IDS.rowSlack).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId(IDS.mcp).textContent).toContain("Everyone starts with nothing.");
    expect(kernel.fake.requests.filter((r) => r.req.method !== "GET")).toEqual([]);
  });

  it("is not shown while Studio can't tell whether Telegram is connected, nor once it is", async () => {
    firstTime(UNREACHABLE);
    await waitFor(() => expect(screen.getByTestId(IDS.listMeta).textContent).toBe("Not connected"));
    expect(screen.queryByTestId(IDS.first)).toBeNull();
    cleanup();
    firstTime(ok({ telegram: { ...TELEGRAM_NONE, token_stored: true, paired: true, status: "connected", poll: "polling" } }));
    await waitFor(() => expect(screen.getByTestId(IDS.count).textContent).toMatch(/^1 connected/));
    expect(screen.queryByTestId(IDS.first)).toBeNull();
    expect(screen.getByTestId(IDS.rowTelegram).getAttribute("aria-selected")).toBe("true");
  });
});

describe("the list", () => {
  it("groups what is connected and what is not, opens on the first connected one, and counts who needs the owner", async () => {
    const kernel = createKernel({ roster: [holding("wright", "Wright", {})], connectors: () => ok({ connectors: [], mcp_connections: [slackRow(), { ...slackRow({ status: "expired" }), kind: "clickup" }] }) });
    await mountScreen(kernel);
    const rowsOf = (group: string) => within(screen.getByRole("group", { name: group })).getAllByRole("option").map((el) => el.getAttribute("data-testid"));
    expect(rowsOf("Connected")).toEqual([IDS.rowSlack, IDS.rowClickup]);
    expect(rowsOf("Not connected")).toEqual([IDS.listRow, IDS.rowGmail, IDS.rowCalendar, IDS.rowJira]);
    expect(rowsOf("Reaching you on your phone")).toEqual([IDS.rowTelegram]);
    expect(screen.getByTestId(IDS.rowSlack).getAttribute("aria-selected")).toBe("true");
    await waitFor(() => expect(screen.getByTestId(IDS.rowSlack).textContent).toBe("SlackNobody can use it yet"));
    expect(screen.getByTestId(IDS.rowClickup).textContent).toBe("ClickUpNeeds reconnecting");
    expect(screen.getByTestId(IDS.count).textContent).toBe("2 connected · 2 need you");
  });

  it("GitHub's pane stays when GitHub is disconnected from it", async () => {
    let row = connector("connected");
    const kernel = createKernel({ connectors: () => ok({ connectors: [row], mcp_connections: [slackRow()] }), disconnect: () => ok({ connector: (row = connector("disconnected")) }) });
    await mountScreen(kernel);
    fireEvent.click(screen.getByTestId(IDS.disconnect));
    fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Disconnect" }));
    await waitFor(() => expect(screen.getByTestId(IDS.empty)).toBeTruthy());
    expect(screen.getByTestId(IDS.listRow).getAttribute("aria-selected")).toBe("true");
  });
});

describe("the tick boxes", () => {
  it("one row per thing, one column per person, Wright first; nothing ticked says so, and no box names a raw tool", async () => {
    await slack([holding("mason", "Mason", {}), holding("wright", "Wright", {})]);
    const head = within(screen.getByTestId(IDS.mcpTicks)).getAllByRole("columnheader").map((el) => el.textContent);
    expect(head[0]).toBe("What they may do");
    expect(head[1]).toContain("Wright");
    expect(head[2]).toContain("Mason");
    expect(screen.getAllByTestId(IDS.mcpTick).map((el) => (el as HTMLInputElement).checked)).toEqual([false, false, false, false]);
    expect(say()).toContain("Connected, but nobody can use it yet");
    expect(screen.getByTestId(IDS.mcpTicks).textContent).toContain("Asks you before anything is sent or changed");
    expect(screen.getByTestId(IDS.mcpTicks).textContent).not.toContain("slack_");
    expect(screen.getByTestId(IDS.mcpSees).textContent).toContain("private channels and direct messages included");
    // What no group names is listed apart, with no box.
    expect(screen.getByTestId(IDS.mcpOther).textContent).toContain("Other tools (1)");
    expect(screen.getByTestId(IDS.mcpOther).querySelector("input")).toBeNull();
  });

  it("a tick for Wright is one save of the whole group, says so, and the page follows", async () => {
    const { kernel } = await slack([holding("wright", "Wright", {}), holding("mason", "Mason", {})]);
    fireEvent.click(box("wright", "read"));
    expect(boxState("wright", "read")).toBe("granted");
    await waitFor(() => expect(document.body.textContent).toContain("Wright gets “Read channels and threads” the next time it starts work."));
    expect(sent(kernel)).toEqual([["wright", { field: "connectors", value: "slack:slack_read_channel,slack_read_thread" }]]);
    expect(say()).toContain("Connected. Wright can use it");
    expect(screen.getByTestId(IDS.mcpSees).textContent).toContain("Wright can see everything your Slack account can see");
  });

  it("two quick ticks for one person both hold: the second is built on the first and sent after it", async () => {
    const started = await slack([holding("mason", "Mason", {})]);
    const first = deferred<ReturnType<typeof ok>>();
    const answer = started.set;
    started.set = () => first.promise;
    fireEvent.click(box("mason", "read"));
    fireEvent.click(box("mason", "post"));
    await waitFor(() => expect(sent(started.kernel)).toHaveLength(1));
    started.set = answer;
    first.resolve(ok({}));
    await waitFor(() => expect(sent(started.kernel)).toHaveLength(2));
    expect(sent(started.kernel)[1]).toEqual(["mason", { field: "connectors", value: "slack:slack_read_channel,slack_read_thread,slack_send_message" }]);
    expect([boxState("mason", "read"), boxState("mason", "post")]).toEqual(["granted", "granted"]);
  });

  it("a tick that isn't saved goes back, says why, and Try again sends it again", async () => {
    const started = await slack([holding("mason", "Mason", { slack: ["slack_send_message"] })]);
    const answer = started.set;
    started.set = () => refused(500, { error: "settings_write_failed", message: "the settings file could not be written" });
    fireEvent.click(box("mason", "read"));
    const failed = await screen.findByTestId(IDS.mcpTickFailed);
    expect(failed.textContent).toContain("may not be saved. Something failed inside the kernel, so Studio can't tell if that worked.");
    expect([boxState("mason", "read"), boxState("mason", "post")]).toEqual(["none", "granted"]);
    started.set = answer;
    fireEvent.click(screen.getByTestId(IDS.mcpTickRetry));
    expect(screen.queryByTestId(IDS.mcpTickFailed)).toBeNull();
    await waitFor(() => expect(sent(started.kernel)).toHaveLength(2));
    await waitFor(() => expect(boxState("mason", "read")).toBe("granted"));
  });

  it("when an earlier tick was saved and the next one is refused, only the refused one goes back", async () => {
    const started = await slack([holding("mason", "Mason", {})]);
    fireEvent.click(box("mason", "read"));
    await waitFor(() => expect(sent(started.kernel)).toHaveLength(1));
    started.set = () => refused(500, { error: "settings_write_failed" });
    fireEvent.click(box("mason", "post"));
    await screen.findByTestId(IDS.mcpTickFailed);
    expect([boxState("mason", "read"), boxState("mason", "post")]).toEqual(["granted", "none"]);
  });

  it("a part of a group is a dash with its count; one click gives the rest, the next takes it all away", async () => {
    const { kernel } = await slack([holding("mason", "Mason", { slack: ["slack_read_channel", "slack_send_message"] })]);
    expect(box("mason", "read").indeterminate).toBe(true);
    expect(screen.getByTestId(IDS.mcpTicks).textContent).toContain("1 of 2");
    expect(screen.getByTestId(IDS.mcpPartly).textContent).toContain("Mason has only part of “Read channels and threads”.");
    fireEvent.click(box("mason", "read"));
    await waitFor(() => expect(boxState("mason", "read")).toBe("granted"));
    fireEvent.click(box("mason", "read"));
    await waitFor(() => expect(sent(kernel)).toHaveLength(2));
    expect(sent(kernel).map(([, body]) => (body as { value: string }).value)).toEqual(["slack:slack_read_channel,slack_send_message,slack_read_thread", "slack:slack_send_message"]);
  });

  it("ticks that can't be read are unknown and locked, never shown as nothing", async () => {
    await slack([holding("wright", "Wright", null), agent("mason", "Mason", ["slack"])]);
    for (const id of ["wright", "mason"]) {
      expect(boxState(id, "read")).toBe("unknown");
      expect(box(id, "read").disabled).toBe(true);
    }
    expect(screen.getByTestId(IDS.mcpTicks).textContent).toContain("unknown");
    expect(say()).not.toContain("nobody");
    expect(screen.getByTestId(IDS.rowSlack).textContent).toBe("SlackConnected");
  });

  it("signed out: the ticks are kept and locked, with Reconnect", async () => {
    await slack([holding("wright", "Wright", { slack: ["slack_send_message"] })], slackRow({ status: "expired" }));
    expect(box("wright", "post").checked).toBe(true);
    expect(box("wright", "post").disabled).toBe(true);
    expect(say()).toContain("Not working until you reconnect");
    expect(say()).toContain("The ticks below are kept");
    expect(screen.getByTestId(IDS.mcpReconnect)).toBeTruthy();
  });

  it("Disconnect says who loses it and that every tick is cleared, and names anyone whose ticks were not", async () => {
    const { kernel } = await slack([holding("wright", "Wright", { slack: ["slack_send_message"] }), holding("mason", "Mason", {})]);
    kernel.fake.route("POST /connectors/mcp/:kind/disconnect", () => ok({ connector: {}, grants: { cleared: ["wright"], not_cleared: ["mason"] } }));
    fireEvent.click(screen.getByTestId(IDS.mcpDisconnect));
    const dialog = screen.getByRole("alertdialog");
    expect(dialog.textContent).toContain("Wright can't use it any more, and every tick is cleared.");
    expect(dialog.textContent).toContain("Remove the “LW Studio” app");
    fireEvent.click(within(dialog).getByRole("button", { name: "Disconnect" }));
    await waitFor(() => expect(screen.getByTestId(IDS.mcpNotice).textContent).toContain("couldn't clear the ticks of Mason"));
  });

  it("follows a grant made elsewhere once the feed says the agent changed", async () => {
    const { kernel } = await slack([holding("mason", "Mason", {})]);
    await waitFor(() => expect(kernel.fake.listenerCount()).toBeGreaterThan(0));
    kernel.roster = [holding("mason", "Mason", { slack: ["slack_send_message"] })];
    emit(kernel, "agent_settings_set", { agent_id: "mason" });
    await waitFor(() => expect(boxState("mason", "post")).toBe("granted"));
  });

  it("columns are used only where every person fits beside the labels", () => {
    expect(columnsFit(554, 3)).toBe(true);
    expect(columnsFit(553, 3)).toBe(false);
    expect(columnsFit(1058, 9)).toBe(true);
    expect(columnsFit(1057, 9)).toBe(false);
  });
});
