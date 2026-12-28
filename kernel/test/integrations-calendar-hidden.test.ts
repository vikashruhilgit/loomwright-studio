// Google Calendar as it ships (D265): the kernel can read it, and nothing offers it until its screen exists. No route,
// no grant, no charter and no row on Integrations. The change that adds the screen deletes this file.
import { afterEach, beforeEach, expect, it } from "vitest";
import { parseConnectorsGrant } from "../src/agents/settings.js";
import { createMcpConnector } from "../src/integrations/mcp/connector.js";
import { mcpRoutes } from "../src/integrations/mcp/routes.js";
import { MCP_KINDS, isMcpKind } from "../src/integrations/mcp/rows.js";
import { CONNECTOR_KINDS, KINDS_WITHOUT_A_SCREEN } from "../src/integrations/types.js";
import { loopEnv } from "./loop-helpers.js";
import type { LoopEnv } from "./loop-helpers.js";

let env: LoopEnv;
beforeEach(() => void (env = loopEnv()));
afterEach(() => env.cleanup());

it("every calendar route answers as for a service Studio doesn't know, and opens nothing", async () => {
  const touched: string[] = [];
  const connector = createMcpConnector({ keychain: { read: (s) => (touched.push(s), undefined) }, writer: { add: (s) => void touched.push(s) } });
  const routes = mcpRoutes(connector).filter((r) => r.path.includes(":kind"));
  expect(routes.length).toBeGreaterThan(3);
  for (const route of routes) {
    const answer = (await route.handler({ store: env.store, now: env.now, params: { kind: "google_calendar" }, body: {} } as never)) as { status: number; body: { error: string } };
    expect([route.path, answer.status, answer.body.error]).toEqual([route.path, 404, "unknown_kind"]);
  }
  expect(touched).toEqual([]);
});

it("no agent's settings can grant it", () => {
  expect(KINDS_WITHOUT_A_SCREEN).toEqual(["google_calendar"]);
  expect(CONNECTOR_KINDS).not.toContain("google_calendar");
  expect(MCP_KINDS).not.toContain("google_calendar");
  expect(isMcpKind("google_calendar")).toBe(false);
  expect(parseConnectorsGrant({ google_calendar: ["calendar_list"] }).ok).toBe(false);
  expect(parseConnectorsGrant(["google_calendar"]).ok).toBe(false);
});
