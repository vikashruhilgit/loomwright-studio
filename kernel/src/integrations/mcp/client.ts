// The MCP client side of an MCP connector (phase 8 item 06, D38): `tools/list`
// and `tools/call` against a hosted server over Streamable HTTP, with the
// access token as a bearer header, and the guarded `fetch` every call to the
// remote side goes through (the OAuth helpers in `oauth.ts` use it too).
//
// The server is untrusted (invariant 3): its tool list, its results and its
// error text are data. So:
//   - every request goes through a URL policy (`https`, or `http` on a
//     loopback host only when a test turns that on), a deadline, and no
//     redirect on a POST (a refresh token or a code is never forwarded to
//     another host); a GET follows at most 3 redirects, each checked again;
//   - `tools/list` is read with a loose result schema, so one tool with an
//     off-shape entry is the planner's to drop (`tools.ts`), never a failure
//     of the whole list;
//   - a result is cut at `MCP_RESULT_MAX_CHARS`, and what a server says about
//     a failure never leaves here in an error, which is a fixed code
//     (`McpClientError`). One call alone hands it back, as `said`, for its
//     caller to clean (`callMcpToolAsking`, D250).
//
// The bearer token is passed in per call and held only for it: nothing here
// stores, logs or echoes one.
//
// The `studio` CLI loads it through the integrations feature, so it imports the
// MCP SDK's client (never the Agent SDK, the session manager or `kernel.ts`).
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport, StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";
import { z } from "zod";

/** The bound on one remote call, request to last byte. */
export const MCP_CALL_TIMEOUT_MS = 30_000;

/** The most text one tool result gives back to a session; the rest is cut. */
export const MCP_RESULT_MAX_CHARS = 200_000;

/** The most tools one server may list: pages are read until this, then the rest is ignored. */
export const MCP_MAX_TOOLS = 500;
const MAX_PAGES = 10;

/** The largest OAuth answer (metadata, registration, tokens) read: a few KB in practice. */
const MAX_OAUTH_BYTES = 1024 * 1024;
const MAX_REDIRECTS = 3;

/** What a remote call can fail with, each the whole of the failure: no server text is kept. */
export type McpClientErrorCode = "unauthorized" | "unreachable" | "timeout" | "protocol" | "refused_url";

/** A failed remote call. `code` is closed; the message is a fixed sentence per code. */
export class McpClientError extends Error {
  readonly code: McpClientErrorCode;
  /** What is safe to record about the answer; `callMcpToolAsking` knows the most. */
  readonly facts: McpAnswerFacts;
  constructor(code: McpClientErrorCode, facts: McpAnswerFacts = {}) {
    super(`the MCP server call failed: ${code}`);
    this.name = "McpClientError";
    this.code = code;
    this.facts = facts;
  }
}

/** What may be recorded about an answer: numbers and the names of its fields, never a value or a word of the server's. */
export interface McpAnswerFacts {
  readonly http_status?: number;
  /** The JSON-RPC error's code. */
  readonly rpc_code?: number;
  /** The service's own error code (`_meta["google.com/error"].code`). */
  readonly service_code?: number;
  /** The result's field names, and `data.<name>` for those of what the tool gave back. */
  readonly fields?: readonly string[];
}

/** The knobs of a remote call. Defaults are the shipped ones; tests turn loopback `http` on and shorten the deadline. */
export interface McpHttpOptions {
  /** Default false: only `https` is allowed. A test sets it so the fake server on 127.0.0.1 is reachable. */
  readonly allowLoopbackHttp?: boolean;
  /** Default `MCP_CALL_TIMEOUT_MS`. */
  readonly timeoutMs?: number;
  /** Default the global `fetch`, read at call time. */
  readonly fetch?: typeof globalThis.fetch;
}

/** Whether `url` may be called: `https`, or `http` to 127.0.0.1, `localhost` or `[::1]` when `allowLoopbackHttp`. No credentials in the URL. */
export function mcpUrlAllowed(url: string | URL, allowLoopbackHttp: boolean = false): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (parsed.username !== "" || parsed.password !== "") return false;
  if (parsed.protocol === "https:") return true;
  return allowLoopbackHttp && parsed.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname);
}

/** `body` as text, or `undefined` once it passes `max` bytes (reading stops and the rest is cancelled). */
async function readBoundedText(body: ReadableStream<Uint8Array> | null, max: number): Promise<string | undefined> {
  if (body === null) return "";
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > max) {
        await reader.cancel().catch(() => undefined);
        return undefined;
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

/** A signal that fires when `timeoutMs` passes or `outer` aborts. */
function deadline(timeoutMs: number, outer: AbortSignal | null | undefined): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return outer === null || outer === undefined ? timeout : AbortSignal.any([timeout, outer]);
}

/**
 * The `fetch` the OAuth helpers use (discovery, registration, token calls):
 * the URL policy on every hop, a deadline, a POST never redirected, a GET
 * redirected at most `MAX_REDIRECTS` times, and the answer read whole up to
 * `MAX_OAUTH_BYTES` (a longer one is a failure) and handed back as a fresh
 * `Response`. A refusal throws `McpClientError("refused_url")`.
 */
export function guardedFetch(options: McpHttpOptions = {}): FetchLike {
  const allow = options.allowLoopbackHttp === true;
  const timeoutMs = options.timeoutMs ?? MCP_CALL_TIMEOUT_MS;
  return async (url, init) => {
    const doFetch = options.fetch ?? globalThis.fetch;
    const method = (init?.method ?? "GET").toUpperCase();
    let target = String(url);
    for (let hop = 0; ; hop++) {
      if (!mcpUrlAllowed(target, allow)) throw new McpClientError("refused_url");
      const res = await doFetch(target, { ...init, redirect: "manual", signal: deadline(timeoutMs, init?.signal) });
      const isRedirect = res.status >= 300 && res.status < 400 && res.headers.has("location");
      if (isRedirect) {
        await res.body?.cancel().catch(() => undefined);
        if (method !== "GET" || hop >= MAX_REDIRECTS) throw new McpClientError("protocol");
        target = new URL(res.headers.get("location") as string, target).toString();
        continue;
      }
      const text = await readBoundedText(res.body, MAX_OAUTH_BYTES);
      if (text === undefined) throw new McpClientError("protocol");
      const headers = new Headers(res.headers);
      headers.delete("content-length");
      headers.delete("content-encoding");
      // A status that has no body (a `Response` refuses one with a body).
      const bodyless = res.status === 204 || res.status === 205 || res.status === 304;
      return new Response(bodyless ? null : text, { status: res.status, statusText: res.statusText, headers });
    }
  };
}

/**
 * The `fetch` the MCP transport uses: the URL policy, a deadline and no
 * redirect, with the body left as a stream (a server may answer a call as an
 * event stream, which a whole-body read would hold back).
 */
function transportFetch(options: McpHttpOptions): FetchLike {
  const allow = options.allowLoopbackHttp === true;
  const timeoutMs = options.timeoutMs ?? MCP_CALL_TIMEOUT_MS;
  return (url, init) => {
    if (!mcpUrlAllowed(url, allow)) return Promise.reject(new McpClientError("refused_url"));
    const doFetch = options.fetch ?? globalThis.fetch;
    return doFetch(String(url), { ...init, redirect: "error", signal: deadline(timeoutMs, init?.signal) });
  };
}

/** A thrown value as one of the client's codes. The thrown message is dropped: it can quote the server. */
function classify(err: unknown): McpClientError {
  if (err instanceof McpClientError) return err;
  if (err instanceof StreamableHTTPError) return new McpClientError(err.code === 401 || err.code === 403 ? "unauthorized" : "protocol", err.code !== undefined && err.code >= 100 && err.code <= 599 ? { http_status: err.code } : {});
  const name = typeof err === "object" && err !== null && "name" in err ? String((err as { name: unknown }).name) : "";
  const code = typeof err === "object" && err !== null && "code" in err ? (err as { code: unknown }).code : undefined;
  if (name === "TimeoutError" || name === "AbortError" || code === -32001) return new McpClientError("timeout");
  if (err instanceof TypeError) return new McpClientError("unreachable");
  return new McpClientError("protocol");
}

/** A connected MCP client over `serverUrl` with `accessToken`; closed afterwards, whatever `fn` does. */
async function withClient<T>(serverUrl: string, accessToken: string, options: McpHttpOptions, fn: (client: Client) => Promise<T>): Promise<T> {
  const timeout = options.timeoutMs ?? MCP_CALL_TIMEOUT_MS;
  const transport = new StreamableHTTPClientTransport(new URL(serverUrl), {
    requestInit: { headers: { authorization: `Bearer ${accessToken}` } },
    fetch: transportFetch(options),
  });
  const client = new Client({ name: "loomwright-studio", version: "1" }, { capabilities: {} });
  try {
    await client.connect(transport, { timeout });
    return await fn(client);
  } catch (err) {
    throw classify(err);
  } finally {
    await client.close().catch(() => undefined);
  }
}

// A loose `tools/list` page: each tool is `unknown`, so the planner (`tools.ts`) judges it.
const ListPage = z.object({ tools: z.array(z.unknown()), nextCursor: z.string().optional() });

/**
 * Every tool `serverUrl` lists, as the server sent each (`unknown`: untrusted
 * and unchecked), up to `MCP_MAX_TOOLS` over at most `MAX_PAGES` pages. The
 * caller's planner decides what a tool is worth; one odd entry never fails the
 * list.
 */
export async function listMcpTools(serverUrl: string, accessToken: string, options: McpHttpOptions = {}): Promise<unknown[]> {
  return withClient(serverUrl, accessToken, options, async (client) => {
    const tools: unknown[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_PAGES && tools.length < MCP_MAX_TOOLS; page++) {
      const res = await client.request({ method: "tools/list", params: cursor === undefined ? {} : { cursor } }, ListPage, { timeout: options.timeoutMs ?? MCP_CALL_TIMEOUT_MS });
      tools.push(...res.tools);
      cursor = res.nextCursor;
      if (cursor === undefined) break;
    }
    return tools.slice(0, MCP_MAX_TOOLS);
  });
}

// A loose `tools/call` answer.
const CallAnswer = z.object({ content: z.array(z.unknown()).optional(), structuredContent: z.unknown().optional(), isError: z.boolean().optional(), _meta: z.unknown().optional() });

/** What a tool call gave back, as text. */
export interface McpCallText {
  /** The result's text blocks, joined; other block kinds are named as omitted. Cut at `MCP_RESULT_MAX_CHARS`. */
  readonly text: string;
  /** The server marked the result `isError`. */
  readonly is_error: boolean;
  /** `text` was cut. */
  readonly truncated: boolean;
}

/** One content block as a line of text: a text block's text, a placeholder for any other kind. */
function blockText(block: unknown): string {
  if (typeof block === "object" && block !== null) {
    const o = block as { type?: unknown; text?: unknown };
    if (o.type === "text" && typeof o.text === "string") return o.text;
    if (typeof o.type === "string") return `[${o.type.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32)} content omitted]`;
  }
  return "[content omitted]";
}

/**
 * Call `name` on `serverUrl` with `args` (a plain object, already checked by
 * the caller) and answer its text. A transport or protocol failure throws
 * `McpClientError`; a tool that ran and failed is `is_error: true`, with the
 * server's text (untrusted: the caller wraps it as data).
 */
export async function callMcpTool(serverUrl: string, accessToken: string, name: string, args: Record<string, unknown>, options: McpHttpOptions = {}): Promise<McpCallText> {
  const res = await requestTool(serverUrl, accessToken, name, args, options);
  const parts = (res.content ?? []).map(blockText);
  if (parts.length === 0 && res.structuredContent !== undefined) parts.push(JSON.stringify(res.structuredContent) ?? "");
  const whole = parts.join("\n");
  const truncated = whole.length > MCP_RESULT_MAX_CHARS;
  return { text: truncated ? whole.slice(0, MCP_RESULT_MAX_CHARS) : whole, is_error: res.isError === true, truncated };
}

/** The one `tools/call` request. */
function requestTool(serverUrl: string, accessToken: string, name: string, args: Record<string, unknown>, options: McpHttpOptions): Promise<z.infer<typeof CallAnswer>> {
  return withClient(serverUrl, accessToken, options, (client) =>
    client.request({ method: "tools/call", params: { name, arguments: args } }, CallAnswer, { timeout: options.timeoutMs ?? MCP_CALL_TIMEOUT_MS }),
  );
}

/**
 * `callMcpTool` for a caller that reads the answer's fields: `data` is the
 * answer's structured content, else its text parsed as JSON, else `undefined`.
 * Untrusted and unchecked: the caller picks out what it knows.
 */
export async function callMcpToolData(serverUrl: string, accessToken: string, name: string, args: Record<string, unknown>, options: McpHttpOptions = {}): Promise<{ readonly data: unknown; readonly is_error: boolean; readonly facts: McpAnswerFacts }> {
  const res = await requestTool(serverUrl, accessToken, name, args, options);
  const service = serviceCodeOf(res._meta);
  return { data: answerData(res), is_error: res.isError === true, facts: service === undefined ? {} : { service_code: service } };
}

/** An answer's structured content, else its text parsed as JSON, else `undefined`. */
function answerData(res: z.infer<typeof CallAnswer>): unknown {
  if (res.structuredContent !== undefined) return res.structuredContent;
  try {
    return JSON.parse((Array.isArray(res.content) ? res.content : []).map(blockText).join("\n"));
  } catch {
    return undefined;
  }
}

// ---- A call the service may answer with a question ----------------------------------

/** The protocol a call that may be asked about is made in (Google's elicitation guide, read 2026-12-26): stateless, one POST per call. */
const ASKING_PROTOCOL = "2026-07-28";

/** The longest answer read from such a call. */
const MAX_ASKING_BYTES = 4 * 1024 * 1024;

/** The question a service put before running a call, as it came (untrusted), and what must be sent back with the owner's answer. */
export interface McpQuestion {
  readonly key: string;
  readonly field: string;
  readonly title: string;
  readonly message: string;
  /** The choices offered, in order: the value sent back and its words. */
  readonly options: readonly { readonly value: string; readonly label: string }[];
  readonly state: string;
}

/** The owner's answer to an `McpQuestion`. */
export interface McpQuestionAnswer {
  readonly key: string;
  readonly field: string;
  readonly value: string;
  readonly state: string;
}

/**
 * How such a call ended. `answered`: the tool ran, or the service refused it (`is_error`, with the service's own HTTP-like
 * `error_code` when it gives one). `asks`: it did not run; the service wants the owner's answer first. `refused`: it did
 * not run. `unauthorized`: the sign-in was turned down (HTTP 401 or 403). `failed`, or a thrown `McpClientError`: nobody
 * knows whether it ran. `said` is a failure in the service's own words, as it sent them: text from outside, which the caller
 * cleans and never logs.
 */
export type McpAskingResult =
  | { readonly kind: "answered"; readonly data: unknown; readonly is_error: boolean; readonly error_code: number | undefined; readonly facts: McpAnswerFacts; readonly said?: string }
  | { readonly kind: "asks"; readonly question: McpQuestion }
  | { readonly kind: "refused"; readonly facts: McpAnswerFacts; readonly said?: string }
  | { readonly kind: "unauthorized"; readonly facts: McpAnswerFacts; readonly said?: string }
  | { readonly kind: "failed"; readonly facts: McpAnswerFacts; readonly said?: string };

/**
 * JSON-RPC errors that say the call never ran: a bad request, method or argument, and the protocol's own three (headers
 * that don't match the body, a client that can't show a question, a version the server doesn't speak).
 */
const NEVER_RAN: readonly number[] = Object.freeze([-32600, -32601, -32602, -32700, -32020, -32021, -32022]);

const MAX_FACT_FIELDS = 40;
/** A code as a small whole number, or nothing. */
const codeOf = (value: unknown): number | undefined => (typeof value === "number" && Number.isInteger(value) && Math.abs(value) < 100_000 ? value : undefined);
/** The service's own error code in an answer's `_meta`. */
const serviceCodeOf = (meta: unknown): number | undefined => codeOf(asRecord(asRecord(meta)?.["google.com/error"])?.["code"]);
/** Field names of letters and `_` alone: a key that could be an id, an address or a token reads `?`. */
const namesOf = (value: unknown, prefix = ""): string[] => Object.keys(asRecord(value) ?? {}).map((key) => prefix + (/^[A-Za-z_]{1,32}$/.test(key) ? key : "?"));

const asRecord = (value: unknown): Record<string, unknown> | undefined => (typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined);
const asText = (value: unknown): string => (typeof value === "string" ? value : "");

/** The JSON-RPC answer in a body that is JSON, or an event stream whose `data:` lines carry it. */
function rpcAnswer(body: string, eventStream: boolean): Record<string, unknown> | undefined {
  const candidates = eventStream ? body.split(/\r?\n\r?\n/).map((e) => e.split(/\r?\n/).filter((l) => l.startsWith("data:")).map((l) => l.slice(5).trimStart()).join("\n")) : [body];
  for (const text of candidates) {
    try {
      const message = asRecord(JSON.parse(text));
      if (message !== undefined && message["id"] === 1 && ("result" in message || "error" in message)) return message;
    } catch {
      // Not an answer: the next event may be.
    }
  }
  return undefined;
}

/** What an error answer says, when it is JSON with a message in it. */
function errorWords(body: string | undefined): { readonly said?: string } {
  try {
    const value = asRecord(JSON.parse(body ?? ""));
    const said = asText(asRecord(value?.["error"])?.["message"]) || asText(value?.["error_description"]) || asText(value?.["message"]);
    return said === "" ? {} : { said };
  } catch {
    return {};
  }
}

/** The one form question in an `input_required` result; `undefined` when it is not one Studio can show. */
function questionOf(result: Record<string, unknown>): McpQuestion | undefined {
  const entries = Object.entries(asRecord(result["inputRequests"]) ?? {});
  const [key, raw] = entries[0] ?? [];
  const request = asRecord(raw);
  const params = asRecord(request?.["params"]);
  if (key === undefined || entries.length !== 1 || request?.["method"] !== "elicitation/create" || params === undefined || typeof result["requestState"] !== "string") return undefined;
  const fields = Object.entries(asRecord(asRecord(params["requestedSchema"])?.["properties"]) ?? {});
  const [field, rawField] = fields[0] ?? [];
  const schema = asRecord(rawField);
  if (field === undefined || fields.length !== 1 || schema === undefined || !Array.isArray(schema["enum"])) return undefined;
  const names = Array.isArray(schema["enumNames"]) ? schema["enumNames"] : [];
  const options = schema["enum"].flatMap((value, i) => (typeof value === "string" ? [{ value, label: asText(names[i]) || value }] : []));
  return { key, field, title: asText(schema["title"]), message: asText(params["message"]), options, state: result["requestState"] };
}

/**
 * Call `name`, saying that Studio can put the service's own question to the owner. With `answer`, the same call again
 * carrying the owner's answer. One POST, never retried here: the caller decides what an unknown end means.
 */
export async function callMcpToolAsking(serverUrl: string, accessToken: string, name: string, args: Record<string, unknown>, answer: McpQuestionAnswer | undefined, options: McpHttpOptions = {}): Promise<McpAskingResult> {
  const body = {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: {
      name,
      arguments: args,
      ...(answer === undefined ? {} : { requestState: answer.state, inputResponses: { [answer.key]: { action: "accept", content: { [answer.field]: answer.value } } } }),
      _meta: {
        "io.modelcontextprotocol/protocolVersion": ASKING_PROTOCOL,
        "io.modelcontextprotocol/clientInfo": { name: "Loomwright Studio", version: "1" },
        "io.modelcontextprotocol/clientCapabilities": { elicitation: { form: {} } },
      },
    },
  };
  let status: number | undefined;
  let text: string | undefined;
  let eventStream: boolean;
  try {
    const res = await transportFetch(options)(serverUrl, {
      method: "POST",
      headers: {
        authorization: `Bearer ${accessToken}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "mcp-protocol-version": ASKING_PROTOCOL,
        // This protocol requires both, equal to the body's: without them the server turns the call down unrun (-32020).
        "mcp-method": "tools/call",
        "mcp-name": name,
      },
      body: JSON.stringify(body),
    });
    status = res.status;
    eventStream = (res.headers.get("content-type") ?? "").includes("text/event-stream");
    text = await readBoundedText(res.body, MAX_ASKING_BYTES);
  } catch (err) {
    throw new McpClientError(classify(err).code, status === undefined ? {} : { http_status: status });
  }
  const http = { http_status: status };
  if (status === 401 || status === 403) return { kind: "unauthorized", facts: http, ...errorWords(text) };
  const message = text === undefined ? undefined : rpcAnswer(text, eventStream);
  const error = asRecord(message?.["error"]);
  if (error !== undefined) {
    const rpc = codeOf(error["code"]);
    const facts = { ...http, ...(rpc === undefined ? {} : { rpc_code: rpc }) };
    const said = asText(error["message"]);
    const words = said === "" ? {} : { said };
    return rpc !== undefined && NEVER_RAN.includes(rpc) ? { kind: "refused", facts, ...words } : { kind: "failed", facts, ...words };
  }
  const result = asRecord(message?.["result"]);
  if (result === undefined) {
    if (status >= 400 && status < 500 && status !== 408) return { kind: "refused", facts: http, ...errorWords(text) };
    return { kind: "failed", facts: http, ...(status >= 400 ? errorWords(text) : {}) };
  }
  const data = answerData(result as z.infer<typeof CallAnswer>);
  const service = serviceCodeOf(result["_meta"]);
  const facts = { ...http, ...(service === undefined ? {} : { service_code: service }), fields: [...namesOf(result), ...namesOf(data, "data.")].slice(0, MAX_FACT_FIELDS) };
  if (result["resultType"] === "input_required") {
    const question = questionOf(result);
    // It did not run, and a question Studio can't show can't be answered.
    return question === undefined ? { kind: "refused", facts } : { kind: "asks", question };
  }
  const failed = result["isError"] === true;
  const said = failed && Array.isArray(result["content"]) ? result["content"].flatMap((b) => asText(asRecord(b)?.["type"] === "text" ? asRecord(b)?.["text"] : undefined) || []).join("\n") : "";
  return { kind: "answered", data, is_error: failed, error_code: service, facts, ...(said === "" ? {} : { said }) };
}
