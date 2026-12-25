// @vitest-environment jsdom
// Integrations, Slack (phase 9, D75 as amended by D76): one click. The build carries the Slack app, so the pane's
// not-connected state is the trackers' one Connect button: one connect call with no body, then Slack's consent page in the
// browser. A build without the app answers `client_unavailable`, shown as "not available in this build". Over the scripted
// bridge of `test-support.tsx`; every value here is invented fixture data.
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
const AUTHORIZE_URL = "https://slack.example.test/oauth/v2_user/authorize?state=fixture-state-slack";

interface Started {
  readonly kernel: Kernel;
  readonly mcp: McpConnection[];
  connect: (req: ApiRequest) => unknown;
}

async function start(mcp: McpConnection[] = []): Promise<Started> {
  const kernel = createKernel({ connectors: () => ok({ connectors: [], mcp_connections: started.mcp }) });
  const started: Started = { kernel, mcp, connect: () => ok({ authorize_url: AUTHORIZE_URL, expires_at: new Date(Date.now() + 600_000).toISOString() }) };
  kernel.fake.route(CONNECT, (req) => started.connect(req) as ReturnType<typeof ok>);
  kernel.fake.route("POST /connectors/mcp/:kind/connect/cancel", () => ok({ cancelled: true }));
  await mountScreen(kernel);
  return started;
}

const select = (testId: string) => fireEvent.click(screen.getByTestId(testId));
const state = (): string | null => screen.getByTestId(IDS.mcp).getAttribute("data-state");

describe("Slack in one click (D76)", () => {
  it("lists Slack beside the trackers; its pane is one Connect button and no field to fill in", async () => {
    await start();
    expect(screen.getByTestId(IDS.rowSlack).textContent).toContain("Slack");
    expect(screen.getByTestId(IDS.rowSlack).textContent).toContain("Not connected");
    select(IDS.rowSlack);
    expect(state()).toBe("none");
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("Connect Slack");
    expect(screen.getByTestId(IDS.mcp).textContent).toContain("Anything that gets sent or changed asks you first.");
    expect(screen.getByTestId(IDS.mcp).querySelectorAll("input")).toHaveLength(0);
    expect(screen.getByTestId(IDS.mcpConnect).textContent).toBe("Connect Slack");
    // Branding: nothing on the pane names the coding tool.
    expect(screen.getByTestId(IDS.mcp).textContent).not.toMatch(/claude code/i);
  });

  it("Connect sends one connect call with no body and opens Slack's consent page", async () => {
    const { kernel } = await start();
    select(IDS.rowSlack);
    select(IDS.mcpConnect);
    await waitFor(() => expect(screen.getByTestId(IDS.mcpWait).getAttribute("data-phase")).toBe("waiting"));
    expect(requests(kernel, CONNECT)).toEqual([{ method: "POST", path: "/connectors/mcp/:kind/connect", params: { kind: "slack" } }]);
    expect(kernel.opened).toEqual([AUTHORIZE_URL]);
    expect(screen.getByTestId(IDS.rowSlack).textContent).toContain("Waiting for you in the browser");
    // The owner allows the app by the name Slack's page shows (D205).
    expect(screen.getByTestId(IDS.mcpWait).textContent).toContain("Allow “LW Studio”");
  });

  it("a build without the Slack app says so (client_unavailable), and opens nothing", async () => {
    const started = await start();
    started.connect = () => refused(409, { error: "client_unavailable", message: "this build of Studio carries no app for this service, so it cannot connect" });
    select(IDS.rowSlack);
    select(IDS.mcpConnect);
    await waitFor(() => expect(screen.getByTestId(IDS.mcpRefused).getAttribute("data-refusal")).toBe("client_unavailable"));
    expect(screen.getByTestId(IDS.mcpRefused).textContent).toContain("Slack isn't available in this build");
    // Said once: the app's words, never the kernel's message after them (D134).
    const said = screen.getByTestId(IDS.mcpRefused).textContent ?? "";
    expect(said.match(/carries no/g)).toHaveLength(1);
    expect(said).not.toContain("carries no app for this service");
    expect(screen.queryByTestId(IDS.mcpRefusedMessage)).toBeNull();
    // It can never succeed in this build, so there is no Try again.
    expect(screen.queryByTestId(IDS.mcpRetry)).toBeNull();
    expect(screen.getByTestId(IDS.mcpRefused).textContent).not.toContain("choose Allow");
    expect(started.kernel.opened).toEqual([]);
  });

  it("a connected Slack shows its tools, and an expired one reconnects in one click", async () => {
    const started = await start([{ kind: "slack", server_url: "https://mcp.slack.com/mcp", status: "expired", granted_tools: ["slack_read_channel", "slack_send_message"], token_expiry: null }]);
    select(IDS.rowSlack);
    await waitFor(() => expect(state()).toBe("expired"));
    expect(screen.getByTestId(IDS.mcpExpired).textContent).toContain("Slack signed Studio out.");
    select(IDS.mcpReconnect);
    await waitFor(() => expect(requests(started.kernel, CONNECT)).toHaveLength(1));
    expect(requests(started.kernel, CONNECT)[0]).toEqual({ method: "POST", path: "/connectors/mcp/:kind/connect", params: { kind: "slack" } });
    started.mcp.splice(0, 1, { kind: "slack", server_url: "https://mcp.slack.com/mcp", status: "connected", granted_tools: ["slack_read_channel", "slack_send_message"], token_expiry: null });
    emit(started.kernel, "connector_status", { connector_id: 3, kind: "slack", status: "connected" });
    await waitFor(() => expect(state()).toBe("connected"));
    // The kernel sent no groups: the plain list is said to be unavailable, and the names are under Details.
    expect(screen.getByTestId(IDS.mcpPlainUnavailable)).toBeTruthy();
    expect(screen.getByTestId(IDS.mcpDetails).textContent).toContain("slack_read_channel, slack_send_message");
  });

  it("the palette's Connect Slack connects, like the trackers'", async () => {
    const { kernel } = await start();
    const found = kernel.registry.get("integrations.connect-slack");
    expect(found?.title).toBe("Connect Slack");
    await found?.run();
    await waitFor(() => expect(requests(kernel, CONNECT)).toHaveLength(1));
    expect(kernel.opened).toEqual([AUTHORIZE_URL]);
  });
});
