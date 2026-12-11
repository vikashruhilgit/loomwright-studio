// @vitest-environment jsdom
// Integrations, Slack (phase 9, D75): the owner's own Slack app. Slack registers no client for Studio, so the pane's
// not-connected state is a three-step setup: Create the Slack app (Studio opens Slack's create-from-manifest page, the
// address read from the kernel's `GET /connectors/mcp/slack/setup`), the app's client ID (and a secret only if Slack asks),
// then Connect, which sends the client once in the connect body. Over the scripted bridge of `test-support.tsx`; every
// value here is invented fixture data.
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ApiRequest, McpConnection } from "../../api/contract";
import { ok } from "../../store/fake-bridge";
import { INTEGRATIONS_TEST_IDS as IDS } from "./model";
import { createKernel, emit, mountScreen, refused, requests } from "./test-support";
import type { Kernel } from "./test-support";

afterEach(() => {
  cleanup();
});

const CONNECT = "POST /connectors/mcp/:kind/connect";
const SETUP = "GET /connectors/mcp/:kind/setup";
const CREATE_APP_URL = "https://api.slack.com/apps?new_app=1&manifest_json=%7B%22fixture%22%3Atrue%7D";
const AUTHORIZE_URL = "https://slack.example.test/oauth/v2_user/authorize?state=fixture-state-slack";
const CLIENT_ID = "1234567890123.9876543210987";
const SECRET = "0123456789abcdef0123456789abcdef";

interface Started {
  readonly kernel: Kernel;
  readonly mcp: McpConnection[];
  connect: (req: ApiRequest) => unknown;
}

async function start(mcp: McpConnection[] = []): Promise<Started> {
  const kernel = createKernel({ connectors: () => ok({ connectors: [], mcp_connections: started.mcp }) });
  const started: Started = { kernel, mcp, connect: () => ok({ authorize_url: AUTHORIZE_URL, expires_at: new Date(Date.now() + 600_000).toISOString() }) };
  kernel.fake.route(CONNECT, (req) => started.connect(req) as ReturnType<typeof ok>);
  kernel.fake.route(SETUP, () => ok({ create_app_url: CREATE_APP_URL, redirect_uri: "http://localhost:47253/callback", scopes: ["channels:history", "chat:write"] }));
  kernel.fake.route("POST /connectors/mcp/:kind/connect/cancel", () => ok({ cancelled: true }));
  await mountScreen(kernel);
  return started;
}

const select = (testId: string) => fireEvent.click(screen.getByTestId(testId));
const state = (): string | null => screen.getByTestId(IDS.mcp).getAttribute("data-state");
const input = (testId: string): HTMLInputElement => screen.getByTestId(testId) as HTMLInputElement;
const type = (testId: string, value: string) => fireEvent.change(input(testId), { target: { value } });
const connectButton = (): HTMLButtonElement => screen.getByTestId(IDS.mcpConnect) as HTMLButtonElement;

describe("Slack's own-app setup (D75)", () => {
  it("lists Slack beside the trackers, and its pane is the three-step setup with Connect off until a client ID is typed", async () => {
    await start();
    expect(screen.getByTestId(IDS.rowSlack).textContent).toContain("Slack");
    expect(screen.getByTestId(IDS.rowSlack).textContent).toContain("not connected");
    select(IDS.rowSlack);
    expect(state()).toBe("none");
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("Connect Slack so Wright and your crew can read channels and, with your approval, post.");
    expect(screen.getByTestId(IDS.slackSetup)).toBeTruthy();
    expect(connectButton().disabled).toBe(true);
    expect(input(IDS.slackClientSecret).type).toBe("password");
    // Branding: nothing on the pane names the coding tool.
    expect(screen.getByTestId(IDS.mcp).textContent).not.toMatch(/claude code/i);
  });

  it("Create the Slack app reads the kernel's setup once and opens Slack's create page in the browser", async () => {
    const { kernel } = await start();
    select(IDS.rowSlack);
    select(IDS.slackCreateApp);
    await waitFor(() => expect(kernel.opened).toEqual([CREATE_APP_URL]));
    expect(requests(kernel, SETUP)).toEqual([{ method: "GET", path: "/connectors/mcp/:kind/setup", params: { kind: "slack" } }]);
    // Opening Slack's page connects nothing.
    expect(requests(kernel, CONNECT)).toEqual([]);
  });

  it("refuses a client ID not in Slack's shape before any call, and keeps Connect off", async () => {
    const { kernel } = await start();
    select(IDS.rowSlack);
    type(IDS.slackClientId, "not-a-client-id");
    expect(connectButton().disabled).toBe(true);
    expect(screen.getByTestId(IDS.mcp).textContent).toContain("A Slack client ID is digits, a dot, then digits");
    fireEvent.click(connectButton());
    expect(requests(kernel, CONNECT)).toEqual([]);
  });

  it("Connect sends the client ID once in the body (no secret when none was typed) and opens Slack's consent page", async () => {
    const { kernel } = await start();
    select(IDS.rowSlack);
    type(IDS.slackClientId, ` ${CLIENT_ID} `);
    expect(connectButton().disabled).toBe(false);
    fireEvent.click(connectButton());
    await waitFor(() => expect(screen.getByTestId(IDS.mcpWait).getAttribute("data-phase")).toBe("waiting"));
    expect(requests(kernel, CONNECT)).toEqual([{ method: "POST", path: "/connectors/mcp/:kind/connect", params: { kind: "slack" }, body: { client_id: CLIENT_ID } }]);
    expect(kernel.opened).toEqual([AUTHORIZE_URL]);
    expect(screen.getByTestId(IDS.rowSlack).textContent).toContain("connecting");
  });

  it("sends a typed secret once, and the pane forgets it as soon as it is sent", async () => {
    const started = await start();
    select(IDS.rowSlack);
    type(IDS.slackClientId, CLIENT_ID);
    type(IDS.slackClientSecret, SECRET);
    started.connect = () => refused(409, { error: "authorization_denied", message: "the service did not grant access" });
    fireEvent.click(connectButton());
    await waitFor(() => expect(screen.getByTestId(IDS.mcpRefused)).toBeTruthy());
    expect(requests(started.kernel, CONNECT)[0]?.body).toEqual({ client_id: CLIENT_ID, client_secret: SECRET });
    // Try again returns to the setup with the client ID kept and the secret gone.
    select(IDS.mcpRetry);
    expect(input(IDS.slackClientId).value).toBe(CLIENT_ID);
    expect(input(IDS.slackClientSecret).value).toBe("");
    expect(document.body.textContent).not.toContain(SECRET);
  });

  it("a connected Slack shows its tools, and an expired one reconnects with no client typed (the kernel reuses the stored one)", async () => {
    const started = await start([{ kind: "slack", server_url: "https://mcp.slack.com/mcp", status: "expired", granted_tools: ["slack_read_channel", "slack_send_message"], token_expiry: null }]);
    select(IDS.rowSlack);
    await waitFor(() => expect(state()).toBe("expired"));
    expect(screen.getByTestId(IDS.mcpExpired).textContent).toContain("Reconnect reuses your app");
    select(IDS.mcpReconnect);
    await waitFor(() => expect(requests(started.kernel, CONNECT)).toHaveLength(1));
    expect(requests(started.kernel, CONNECT)[0]).toEqual({ method: "POST", path: "/connectors/mcp/:kind/connect", params: { kind: "slack" } });
    started.mcp.splice(0, 1, { kind: "slack", server_url: "https://mcp.slack.com/mcp", status: "connected", granted_tools: ["slack_read_channel", "slack_send_message"], token_expiry: null });
    emit(started.kernel, "connector_status", { connector_id: 3, kind: "slack", status: "connected" });
    await waitFor(() => expect(state()).toBe("connected"));
    expect(screen.getAllByTestId(IDS.mcpTool).map((row) => row.getAttribute("data-tool"))).toEqual(["slack_read_channel", "slack_send_message"]);
  });

  it("the palette's Connect Slack opens the pane and never connects (the client is typed there)", async () => {
    const { kernel } = await start();
    const found = kernel.registry.get("integrations.connect-slack");
    expect(found?.title).toBe("Connect Slack");
    await found?.run();
    await waitFor(() => expect(state()).toBe("none"));
    expect(screen.getByTestId(IDS.slackSetup)).toBeTruthy();
    expect(requests(kernel, CONNECT)).toEqual([]);
  });
});
