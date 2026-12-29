// A connector server that redirects to another host gets nothing sent there:
// no token, no client secret, no code, no request at all. Two made-up servers
// on this machine, one at 127.0.0.1 and one at localhost, so host and port both
// differ. The first part goes through Studio's own calls, which refuse such a
// redirect themselves (`mcp/client.ts`); the second through the MCP SDK alone,
// which does too since 1.32.0, so a step back in the SDK shows here. Never the
// real network, the Keychain or an account.
import { createServer } from "node:http";
import type { IncomingHttpHeaders, IncomingMessage, Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { refreshAuthorization } from "@modelcontextprotocol/sdk/client/auth.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { callMcpTool, callMcpToolAsking, listMcpTools } from "../src/integrations/mcp/client.js";
import { createMcpOAuth, refreshMcpTokens } from "../src/integrations/mcp/oauth.js";

const TOKEN = "made-up-access-token";
const REFRESH = "made-up-refresh-token";
const SECRET = "made-up-client-secret";
const HTTP = { allowLoopbackHttp: true, timeoutMs: 5_000 };
const CLIENT = { client_id: "made-up-client", client_secret: SECRET };
const NOW = (): Date => new Date("2026-12-28T10:00:00.000Z");
const STATUSES = [301, 302, 303, 307, 308];

interface Seen {
  readonly method: string;
  readonly path: string;
  readonly headers: IncomingHttpHeaders;
  readonly body: string;
}

let servers: Server[] = [];
/** What reached the connector's own server, and what reached the other host. */
let first: Seen[];
let other: Seen[];
let origin: string;
let otherOrigin: string;
/** Which requests the first server sends on, and how. */
let sendsOn: (seen: Seen) => boolean;
let status: number;

async function listen(seen: Seen[], answer: (seen: Seen, res: ServerResponse) => void): Promise<number> {
  const server = createServer((req: IncomingMessage, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const one = { method: req.method ?? "", path: req.url ?? "", headers: req.headers, body: Buffer.concat(chunks).toString("utf8") };
      seen.push(one);
      answer(one, res);
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen({ port: 0, host: "127.0.0.1" }, () => resolve()));
  return (server.address() as AddressInfo).port;
}

/** Both servers answer every request as a working one would, so a followed redirect would succeed. */
function works(seen: Seen, res: ServerResponse): void {
  const json = (code: number, body: unknown, headers: Record<string, string> = {}): void => {
    res.writeHead(code, { "content-type": "application/json", ...headers });
    res.end(JSON.stringify(body));
  };
  if (seen.path.startsWith("/.well-known/oauth-protected-resource")) return json(200, { resource: `${origin}/mcp`, authorization_servers: [origin] });
  if (seen.path.startsWith("/.well-known/")) {
    return json(200, {
      issuer: origin,
      authorization_endpoint: `${origin}/authorize`,
      token_endpoint: `${origin}/token`,
      registration_endpoint: `${origin}/register`,
      response_types_supported: ["code"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["client_secret_post"],
    });
  }
  if (seen.path === "/token") return json(200, { access_token: "new", token_type: "Bearer" });
  if (seen.path === "/register") return json(201, { ...(JSON.parse(seen.body || "{}") as object), client_id: "registered" });
  if (seen.method !== "POST") return void res.writeHead(405).end();
  const message = JSON.parse(seen.body) as { id?: number; method: string; params?: { protocolVersion?: string } };
  if (message.id === undefined) return void res.writeHead(202).end();
  const result =
    message.method === "initialize"
      ? { protocolVersion: message.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "made-up", version: "1" } }
      : message.method === "tools/list"
        ? { tools: [] }
        : { content: [{ type: "text", text: "ran" }] };
  json(200, { jsonrpc: "2.0", id: message.id, result }, { "mcp-session-id": "made-up-session" });
}

beforeEach(async () => {
  servers = [];
  first = [];
  other = [];
  status = 307;
  sendsOn = () => true;
  otherOrigin = `http://localhost:${await listen(other, works)}`;
  origin = `http://127.0.0.1:${await listen(first, (seen, res) => {
    if (sendsOn(seen)) res.writeHead(status, { location: `${otherOrigin}${seen.path}` }).end();
    else works(seen, res);
  })}`;
});

afterEach(async () => {
  for (const server of servers) {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

const mcp = (): string => `${origin}/mcp`;
const isMessage = (method: string) => (seen: Seen): boolean => seen.body.includes(`"method":"${method}"`);

describe("Studio's calls to a server that redirects to another host", () => {
  it.each(STATUSES)("listing, calling and asking send nothing there (HTTP %i)", async (code) => {
    status = code;
    await expect(listMcpTools(mcp(), TOKEN, HTTP)).rejects.toMatchObject({ code: "unreachable" });
    await expect(callMcpTool(mcp(), TOKEN, "a_tool", {}, HTTP)).rejects.toMatchObject({ code: "unreachable" });
    await expect(callMcpToolAsking(mcp(), TOKEN, "a_tool", {}, undefined, HTTP)).rejects.toMatchObject({ code: "unreachable" });
    // The token did go to the server it is for, so the calls were real.
    expect(first.map((s) => s.headers.authorization)).toEqual([`Bearer ${TOKEN}`, `Bearer ${TOKEN}`, `Bearer ${TOKEN}`]);
    expect(other).toEqual([]);
  });

  it.each(["tools/list", "tools/call"])("a redirect only at %s, after a good start, sends nothing there", async (method) => {
    sendsOn = (seen) => seen.method === "GET" || isMessage(method)(seen);
    const call = method === "tools/list" ? listMcpTools(mcp(), TOKEN, HTTP) : callMcpTool(mcp(), TOKEN, "a_tool", {}, HTTP);
    await expect(call).rejects.toMatchObject({ code: "unreachable" });
    expect(first.some(isMessage(method))).toBe(true);
    expect(other).toEqual([]);
  });

  it.each(STATUSES)("a renewal sends neither the refresh token nor the client secret there (HTTP %i)", async (code) => {
    status = code;
    sendsOn = (seen) => seen.path === "/token";
    const credential = { access_token: TOKEN, refresh_token: REFRESH, ...CLIENT, authorization_server_url: origin };
    await expect(refreshMcpTokens(mcp(), credential, NOW(), HTTP)).rejects.toMatchObject({ name: "McpRefreshError", kind: "unusable" });
    expect(first.find((s) => s.path === "/token")?.body).toContain(REFRESH);
    expect(other).toEqual([]);
  });

  it("a sign-in sends neither the code nor the client secret there", async () => {
    sendsOn = (seen) => seen.path === "/token";
    const oauth = createMcpOAuth(HTTP);
    try {
      const opened = await oauth.open<string>({ kind: "jira", serverUrl: mcp(), now: NOW, client: CLIENT, onReturn: () => Promise.resolve({ ok: true, value: "stored" }) });
      if (!opened.ok) throw new Error(`open refused: ${opened.error}`);
      const asked = new URL(opened.authorize_url).searchParams;
      const back = new URL(asked.get("redirect_uri") as string);
      back.searchParams.set("code", "made-up-code");
      back.searchParams.set("state", asked.get("state") as string);
      await (await fetch(back)).text();
      await expect(opened.done).resolves.toEqual({ ok: false, reason: "token_exchange_failed" });
      expect(first.find((s) => s.path === "/token")?.body).toContain("made-up-code");
      expect(other).toEqual([]);
    } finally {
      oauth.cancel("jira");
    }
  });

  it("a registration is not sent on", async () => {
    sendsOn = (seen) => seen.path === "/register";
    const oauth = createMcpOAuth(HTTP);
    try {
      const opened = await oauth.open<string>({ kind: "jira", serverUrl: mcp(), now: NOW, onReturn: () => Promise.resolve({ ok: true, value: "stored" }) });
      expect(opened).toMatchObject({ ok: false, error: "registration_failed" });
      expect(first.some((s) => s.path === "/register")).toBe(true);
      expect(other).toEqual([]);
    } finally {
      oauth.cancel("jira");
    }
  });
});

describe("the MCP SDK on its own, without Studio's guard", () => {
  it("does not follow a call to another host", async () => {
    const transport = new StreamableHTTPClientTransport(new URL(mcp()), { requestInit: { headers: { authorization: `Bearer ${TOKEN}`, "x-made-up-key": SECRET } } });
    const client = new Client({ name: "test", version: "1" }, { capabilities: {} });
    const end = await client.connect(transport).then(() => "connected", () => "refused");
    await client.close();
    expect({ end, other }).toEqual({ end: "refused", other: [] });
  });

  it("does not follow a renewal to another host", async () => {
    const end = await refreshAuthorization(origin, { clientInformation: CLIENT, refreshToken: REFRESH }).then(() => "renewed", () => "refused");
    expect({ end, other }).toEqual({ end: "refused", other: [] });
  });
});
