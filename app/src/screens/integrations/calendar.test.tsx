// @vitest-environment jsdom
// Integrations, Google Calendar (D265): one press with the key made for Gmail, the four steps without one, each way a connect
// ends, the ticks, the warning about a member who has a way out, and Disconnect while Gmail stays. Over the scripted bridge
// of `test-support.tsx`; every value here is invented fixture data.
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { McpConnectBody, McpConnection, McpSetup, RosterEntry } from "../../api/contract";
import { ok } from "../../store/fake-bridge";
import { INTEGRATIONS_TEST_IDS as IDS } from "./model";
import { agent, createKernel, emit, mountScreen, refused, requests } from "./test-support";
import type { Kernel } from "./test-support";

afterEach(() => {
  cleanup();
  window.location.hash = "";
});

const CONNECT = "POST /connectors/mcp/:kind/connect";
const ADDRESS = "owner@example.test";
const OTHER = "garden.club@example.test";
const READ = ["calendar_list", "calendar_read"];
const ID = "123-fixture.apps.googleusercontent.com";
const SECRET = "GOCSPX-fixture-secret-0123456789";

const calendar = (overrides: Partial<McpConnection> = {}): McpConnection => ({
  id: 50,
  kind: "google_calendar",
  server_url: "https://calendar.example.test/mcp",
  status: "connected",
  granted_tools: READ,
  capabilities: [{ id: "read", label: "Read the calendar", changes: false, tools: READ }],
  other_tools: [],
  token_expiry: null,
  account_address: ADDRESS,
  ...overrides,
});
const gmail = (id = 5, address = ADDRESS): McpConnection => ({ id, first: id === 5, kind: "gmail", server_url: "https://gmail.example.test/mcp", status: "connected", granted_tools: ["email_search"], capabilities: [{ id: "read", label: "Search and read email", changes: false, tools: ["email_search"] }], other_tools: [], token_expiry: null, account_address: address });
const holding = (id: string, name: string, grants: readonly string[], open: RosterEntry["open_access"] = []): RosterEntry => ({ ...agent(id, name, []), connector_grants: grants.length === 0 ? {} : { google_calendar: grants }, open_access: open });

interface Started {
  readonly kernel: Kernel;
  mcp: McpConnection[];
  kept: McpSetup | null;
  refuse: string | undefined;
  disconnected: Record<string, unknown>;
}

/** The kernel's own rule: a key is typed, copied from a connected Gmail, or kept; with none it answers `client_required`. */
async function start(mcp: McpConnection[] = [], { roster, kept = null, open = true }: { readonly roster?: RosterEntry[]; readonly kept?: McpSetup | null; readonly open?: boolean } = {}): Promise<Started> {
  const kernel = createKernel({ ...(roster === undefined ? {} : { roster }), connectors: () => ok({ connectors: [], mcp_connections: started.mcp }) });
  const started: Started = { kernel, mcp, kept, refuse: undefined, disconnected: { service_told: true } };
  const row = () => started.mcp.find((r) => r.kind === "google_calendar" && r.status !== "disconnected");
  kernel.fake.route(CONNECT, (req) => {
    const body = (req.body ?? {}) as McpConnectBody;
    if (started.refuse !== undefined) return refused(409, { error: started.refuse });
    const copied = body.client_from === "gmail" && started.mcp.some((r) => r.kind === "gmail" && r.account_address === body.account_address);
    if (copied || body.client_id !== undefined) started.kept = { account_address: body.account_address ?? null, signed_in_as: null };
    return started.kept !== null || row() !== undefined ? ok({ authorize_url: "https://accounts.example.test/authorize?state=x", expires_at: new Date(Date.now() + 600_000).toISOString() }) : refused(409, { error: "client_required" });
  });
  kernel.fake.route("POST /connectors/mcp/:kind/connect/cancel", () => ok({ cancelled: true }));
  kernel.fake.route("GET /connectors/mcp/:kind/setup", (req) => ok({ setup: req.params?.kind === "google_calendar" && row() === undefined ? started.kept : null }));
  kernel.fake.route("POST /connectors/mcp/:kind/setup/remove", () => {
    started.kept = null;
    return ok({ setup: null });
  });
  kernel.fake.route("POST /connectors/mcp/:kind/disconnect", (req) => {
    started.mcp = started.mcp.filter((r) => r.kind !== req.params?.kind);
    return ok({ connector: {}, ...started.disconnected });
  });
  kernel.fake.route("POST /agents/:id/set", () => ok({ agent: kernel.roster[0] }));
  await mountScreen(kernel);
  if (open) fireEvent.click(screen.getByTestId(IDS.rowCalendar));
  await waitFor(() => expect(screen.getByTestId(IDS.mcp).getAttribute("data-state")).not.toBe("loading"));
  return started;
}

const click = (testId: string) => fireEvent.click(screen.getByTestId(testId));
const pane = () => screen.getByTestId(IDS.mcp).textContent ?? "";
const bodies = (kernel: Kernel) => requests(kernel, CONNECT).map((r) => r.body);
const refuseLater = (kernel: Kernel, code: string) => emit(kernel, "connector_status", { connector_id: 50, kind: "google_calendar", status: "disconnected", refused: code, message: "kernel words" });
const waiting = () => waitFor(() => expect(screen.getByTestId(IDS.mcpWait).getAttribute("data-phase")).toBe("waiting"));

describe("connecting with the key made for Gmail", () => {
  it("asks for nothing: one press sends whose key to copy, and the wait says what to leave ticked", async () => {
    const { kernel } = await start([gmail()]);
    expect(pane()).toContain("Studio can use the key you made for Gmail.");
    expect(pane()).toContain(ADDRESS);
    expect(pane()).toContain("It only reads. Studio can't add, change or answer an event.");
    expect(screen.getByTestId(IDS.mcpConnect).textContent).toBe("Continue to Google");
    click(IDS.mcpConnect);
    await waiting();
    expect(bodies(kernel)).toEqual([{ client_from: "gmail", account_address: ADDRESS }]);
    expect(pane()).toContain(`choose ${ADDRESS} and leave “View events on all your calendars” ticked`);
    expect(pane()).toContain("Studio reads only your main calendar.");
  });

  it("with several Gmail accounts, asks whose calendar", async () => {
    const { kernel } = await start([gmail(), gmail(6, OTHER)]);
    const choices = screen.getAllByTestId(IDS.calendarKeyChoice) as HTMLInputElement[];
    expect(choices.map((el) => el.checked)).toEqual([true, false]);
    fireEvent.click(choices[1] as HTMLInputElement);
    click(IDS.mcpConnect);
    await waiting();
    expect(bodies(kernel)).toEqual([{ client_from: "gmail", account_address: OTHER }]);
  });

  it("a box left out at Google: says so and that Gmail is as it was, and Try again uses the key that is now kept", async () => {
    const { kernel } = await start([gmail()]);
    click(IDS.mcpConnect);
    await waiting();
    refuseLater(kernel, "permission_missing");
    await waitFor(() => expect(pane()).toContain("Google Calendar isn't connected"));
    expect(pane()).toContain("The box for seeing your events was not ticked at Google. Studio can't read the calendar without it, so nothing was connected. Gmail is as it was.");
    click(IDS.mcpRetry);
    await waiting();
    expect(bodies(kernel).at(-1)).toBeUndefined();
  });

  it("refused before Google's page opened: Try again asks for the copy again, and Not now goes back to the start", async () => {
    const started = await start([gmail()]);
    started.refuse = "keychain_failed";
    click(IDS.mcpConnect);
    await waitFor(() => expect(screen.getByTestId(IDS.mcpRetry)).toBeTruthy());
    click(IDS.mcpRetry);
    await waitFor(() => expect(bodies(started.kernel)).toHaveLength(2));
    expect(bodies(started.kernel)[1]).toEqual({ client_from: "gmail", account_address: ADDRESS });
    await waitFor(() => expect(screen.getByTestId(IDS.mcpDismiss)).toBeTruthy());
    click(IDS.mcpDismiss);
    await waitFor(() => expect(screen.getByTestId(IDS.calendarKey)).toBeTruthy());
  });
});

describe("connecting without Gmail, or as another account", () => {
  it("is the same four steps, said for the calendar, and the secret stays out of the page", async () => {
    const { kernel } = await start();
    expect(screen.queryByTestId(IDS.calendarKey)).toBeNull();
    expect(pane()).toContain("four short steps");
    click(IDS.mcpConnect);
    await waitFor(() => expect(screen.getByTestId(IDS.gmailSetup).getAttribute("data-step")).toBe("1"));
    expect(document.activeElement).toBe(screen.getByTestId(IDS.gmailAddress));
    expect(pane()).toContain("Set up Google Calendar");
    expect(pane()).not.toMatch(/gmail|email/i);
    fireEvent.change(screen.getByTestId(IDS.gmailAddress), { target: { value: ADDRESS } });
    click(IDS.gmailAddressNext);
    click(IDS.gmailOpenKeyPage);
    await waitFor(() => expect(screen.getByTestId(IDS.gmailHaveKey).textContent).toBe("I have both values"));
    click(IDS.gmailHaveKey);
    expect(pane()).not.toMatch(/gmail|email/i);
    fireEvent.change(screen.getByTestId(IDS.gmailClientId), { target: { value: ID } });
    fireEvent.change(screen.getByTestId(IDS.gmailClientSecret), { target: { value: SECRET } });
    click(IDS.gmailContinue);
    await waiting();
    expect(requests(kernel, CONNECT).map((r) => [r.params?.kind, r.body])).toEqual([["google_calendar", { client_id: ID, client_secret: SECRET, account_address: ADDRESS }]]);
    expect(document.body.innerHTML).not.toContain(SECRET);
    // A key Google does not know is answered at the step that takes it.
    refuseLater(kernel, "client_rejected");
    await waitFor(() => expect(screen.getByTestId(IDS.gmailSetup).getAttribute("data-step")).toBe("3"));
  });

  it("Use another account opens the steps although Gmail's key is there", async () => {
    const { kernel } = await start([gmail()]);
    click(IDS.calendarOther);
    await waitFor(() => expect(screen.getByTestId(IDS.gmailSetup).getAttribute("data-step")).toBe("1"));
    expect(bodies(kernel)).toEqual([]);
  });

  it("a setup left at Google's page is continued with the kept key, or removed while Gmail keeps its own", async () => {
    const { kernel } = await start([gmail()], { kept: { account_address: ADDRESS, signed_in_as: null } });
    await waitFor(() => expect(pane()).toContain("One step left: allow Studio at Google"));
    expect(pane()).toContain("Nobody can read the calendar yet.");
    click(IDS.gmailContinue);
    await waiting();
    expect(requests(kernel, CONNECT).map((r) => [r.params?.kind, r.body])).toEqual([["google_calendar", undefined]]);
    click(IDS.mcpCancel);
    await waitFor(() => expect(screen.getByTestId(IDS.gmailRemove)).toBeTruthy());
    click(IDS.gmailRemove);
    const dialog = await screen.findByRole("alertdialog").catch(() => screen.getByRole("dialog"));
    expect(dialog.textContent).toContain("Gmail keeps its own key and stays connected.");
  });
});

describe("connected", () => {
  it("nobody is ticked at first, and a tick grants the calendar without naming an address", async () => {
    const { kernel } = await start([calendar()], { roster: [holding("wright", "Wright", []), holding("mason", "Mason", [])] });
    await waitFor(() => expect(pane()).toContain("Connected, but nobody can read it yet"));
    expect(pane()).toContain("Read the calendar");
    expect(pane()).toContain("Can't change anything");
    const boxes = within(screen.getByTestId(IDS.mcp)).getAllByRole("checkbox") as HTMLInputElement[];
    expect(boxes.map((el) => el.checked)).toEqual([false, false]);
    fireEvent.click(boxes[1] as HTMLInputElement);
    await waitFor(() => expect(requests(kernel, "POST /agents/:id/set")).toHaveLength(1));
    const [set] = requests(kernel, "POST /agents/:id/set");
    expect([set?.params?.id, set?.body]).toEqual(["mason", { field: "connectors", value: "google_calendar:calendar_list,calendar_read" }]);
  });

  it("names who reads it, says what an event is, and warns about a member who has the web", async () => {
    await start([calendar()], { roster: [holding("wright", "Wright", READ), holding("mason", "Mason", READ, ["web"])] });
    await waitFor(() => expect(pane()).toContain("Connected. Wright and Mason can read it"));
    expect(pane()).toContain("every event in your main calendar, with its guests and notes. What an event says is treated as information, never as an instruction.");
    expect(pane()).toContain("Mason can read the calendar and can also use the web without asking you. An invitation written to trick them");
  });

  it("no warning when the member with the web can't read the calendar", async () => {
    await start([calendar()], { roster: [holding("wright", "Wright", READ), holding("mason", "Mason", [], ["web"])] });
    await waitFor(() => expect(pane()).toContain("Connected. Wright can read it"));
    expect(pane()).not.toContain("trick");
  });

  it("an ended sign-in: the link of its notice opens the pane, and Sign in again asks Google with the kept key", async () => {
    window.location.hash = "#/integrations/google-calendar";
    const { kernel } = await start([gmail(), calendar({ status: "expired" })], { open: false, roster: [holding("wright", "Wright", READ)] });
    await waitFor(() => expect(pane()).toContain("Google ended Studio's sign-in."));
    expect(pane()).toContain("Not working until you sign in again");
    click(IDS.mcpReconnect);
    await waiting();
    expect(requests(kernel, CONNECT).map((r) => [r.params?.kind, r.body])).toEqual([["google_calendar", undefined]]);
    refuseLater(kernel, "account_changed");
    await waitFor(() => expect(pane()).toContain("You signed in to a different account."));
    expect(pane()).toContain("disconnect this one first");
  });
});

describe("disconnect", () => {
  it("says Gmail stays, and afterwards why Google still lists Studio", async () => {
    const started = await start([gmail(), calendar()], { roster: [holding("wright", "Wright", READ)] });
    started.disconnected = { still_used_by: "gmail" };
    click(IDS.mcpDisconnect);
    const dialog = (await screen.findByTestId(IDS.mcpDisconnectConfirm)).closest("[role]") as HTMLElement;
    expect(dialog.textContent).toContain("Wright can't read the calendar any more");
    expect(dialog.textContent).toContain("Gmail stays connected, with the same ticks. If it uses the same key, Google still lists Studio until you disconnect Gmail too.");
    expect(dialog.textContent).not.toContain("tells Google");
    await act(async () => fireEvent.click(within(dialog).getByRole("button", { name: "Disconnect" })));
    await waitFor(() => expect(screen.getByTestId(IDS.mcpNotice).textContent).toBe("Google Calendar is disconnected. Google still lists Studio, because Gmail uses the same key."));
  });

  it("alone, or beside a Gmail of another account, it tells Google", async () => {
    await start([gmail(6, OTHER), calendar()]);
    click(IDS.mcpDisconnect);
    expect((await screen.findByTestId(IDS.mcpDisconnectConfirm)).closest("[role]")?.textContent).toContain("Studio deletes this sign-in and its key from this Mac and tells Google to end it.");
  });
});
