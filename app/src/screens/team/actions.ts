// Team's calls to the kernel: one function per owner route, shared by each
// button and its ⌘K command so both always call the same route. Every call
// goes through the preload bridge (`ApiRequest`: `params` fill the path's
// `:segments`), never a hand-rolled fetch. A write's result reaches the cards
// through the live feed (`agent_*` events refetch `agents`), never through a
// local edit of the roster.
import type {
  AgentAccessGain,
  AgentChangeResponse,
  AgentConnectorsSetBody,
  AgentCreateBody,
  AgentCreateResponse,
  AgentDetailResponse,
  AgentEditBody,
  AgentEditResponse,
  AgentEditSaved,
  AgentSetResponse,
  AgentWorkspaceAddBody,
  AgentWorkspaceAddResponse,
  ApiRequest,
  ApiResult,
  AskResponse,
  ConnectorsResponse,
  McpConnectionKind,
  StudioBridge,
} from "../../api/contract";
import { type CallOutcome, outcomeOf } from "./model";

async function call<R>(api: StudioBridge, request: ApiRequest): Promise<CallOutcome<R>> {
  let result: ApiResult<R> | undefined;
  try {
    result = await api.request<R>(request);
  } catch {
    // The IPC call itself failed (no answer from the main process): said as such, never swallowed.
    result = undefined;
  }
  return outcomeOf(result);
}

/** `GET /agents/:id`: a crew member's settings, never list, workspaces, memory files and charter prose. Never called for Wright. */
export function fetchAgentDetail(api: StudioBridge, id: string): Promise<CallOutcome<AgentDetailResponse>> {
  return call<AgentDetailResponse>(api, { method: "GET", path: "/agents/:id", params: { id } });
}

/** `POST /agents`: the owner's create, with the charter as the form built it. */
export function createAgent(api: StudioBridge, charter: AgentCreateBody): Promise<CallOutcome<AgentCreateResponse>> {
  return call<AgentCreateResponse>(api, { method: "POST", path: "/agents", body: charter });
}

/** `GET /agents/:id/edit` (D198): what the Edit form opens with. Wright's too. */
export function fetchAgentEdit(api: StudioBridge, id: string): Promise<CallOutcome<AgentEditResponse>> {
  return call<AgentEditResponse>(api, { method: "GET", path: "/agents/:id/edit", params: { id } });
}

/** A save's answer: saved; a confirm to give first, with what it gives; changed elsewhere since the form opened; or refused. */
export type SaveOutcome =
  | { readonly kind: "saved" }
  | { readonly kind: "confirm"; readonly gains: readonly AgentAccessGain[]; readonly confirm: string }
  | { readonly kind: "changed" }
  | { readonly kind: "refused"; readonly message: string; readonly field?: string };

/** `POST /agents/:id/edit` (D198): every change in one save, or none of it. */
export async function saveAgentEdit(api: StudioBridge, id: string, body: AgentEditBody): Promise<SaveOutcome> {
  let result: ApiResult<AgentEditSaved> | undefined;
  try {
    result = await api.request<AgentEditSaved>({ method: "POST", path: "/agents/:id/edit", params: { id }, body });
  } catch {
    result = undefined;
  }
  if (result?.ok === true) return { kind: "saved" };
  const answer = (result !== undefined && "body" in result ? result.body : {}) as { readonly error?: unknown; readonly message?: unknown; readonly gains?: unknown; readonly confirm?: unknown };
  if (answer.error === "changed") return { kind: "changed" };
  if (answer.error === "confirm_required" && typeof answer.confirm === "string" && Array.isArray(answer.gains)) return { kind: "confirm", gains: answer.gains as AgentAccessGain[], confirm: answer.confirm };
  const outcome = outcomeOf(result);
  const message = typeof answer.message === "string" ? answer.message : outcome.ok ? "" : outcome.message;
  return { kind: "refused", message, ...(outcome.ok || outcome.field === undefined ? {} : { field: outcome.field }) };
}

/**
 * The values of a GitHub grant change: `github` (read), `github:write`, and `github:none`, which drops only the
 * GitHub key. The app never sends `none` for a GitHub change: it also drops the member's Jira and ClickUp tools.
 */
export type GithubGrantValue = "github" | "github:write" | "github:none";

/** `POST /agents/:id/set` with `{field: "connectors", value}`: the GitHub level only, every MCP tool grant kept. The owner's route only; a session cannot set it. */
export function setAgentConnectors(api: StudioBridge, id: string, value: GithubGrantValue): Promise<CallOutcome<AgentSetResponse>> {
  const body: AgentConnectorsSetBody = { field: "connectors", value };
  return call<AgentSetResponse>(api, { method: "POST", path: "/agents/:id/set", params: { id }, body });
}

/**
 * `POST /agents/:id/set` with `{field: "connectors", value: "<kind>:<tool>[,<tool>…]"}`: the owner's per-tool grant
 * for one MCP kind (`jira`, `clickup`); no tools sends `"<kind>:none"`, which drops that kind and keeps every other
 * key. A separate setter from `setAgentConnectors`, whose value is only ever one of the three GitHub values (`GithubGrantValue`). The caller passes
 * tool names as the server listed them; the kernel refuses a malformed list by name.
 */
export function setAgentMcpTools(api: StudioBridge, id: string, kind: McpConnectionKind, tools: readonly string[]): Promise<CallOutcome<AgentSetResponse>> {
  const body: AgentConnectorsSetBody = { field: "connectors", value: `${kind}:${tools.length === 0 ? "none" : tools.join(",")}` };
  return call<AgentSetResponse>(api, { method: "POST", path: "/agents/:id/set", params: { id }, body });
}

/** D115: `POST /agents/:id/workspaces/add {path}`, the owner's confirm of one folder the kernel flagged. A session can't call it. */
export function addAgentWorkspace(api: StudioBridge, id: string, path: string): Promise<CallOutcome<AgentWorkspaceAddResponse>> {
  const body: AgentWorkspaceAddBody = { path };
  return call<AgentWorkspaceAddResponse>(api, { method: "POST", path: "/agents/:id/workspaces/add", params: { id }, body });
}

/** `GET /connectors`: every connector row, none when nothing is connected. Read here, not a store resource. */
export function fetchConnectors(api: StudioBridge): Promise<CallOutcome<ConnectorsResponse>> {
  return call<ConnectorsResponse>(api, { method: "GET", path: "/connectors" });
}

/** `POST /agents/:id/off` or `/on`. */
export function turnAgent(api: StudioBridge, id: string, to: "on" | "off"): Promise<CallOutcome<AgentChangeResponse>> {
  return call<AgentChangeResponse>(api, { method: "POST", path: to === "on" ? "/agents/:id/on" : "/agents/:id/off", params: { id } });
}

/**
 * `POST /agents/:id/archive` or `/restore` (hk-1). Archive turns the member off and takes it out of the lists;
 * the kernel refuses it (`in_use_by_playbook`, `live_session`, `reserved`) with a reason naming what uses it.
 * Restore brings it back, still off.
 */
export function archiveAgent(api: StudioBridge, id: string, to: "archive" | "restore"): Promise<CallOutcome<AgentChangeResponse>> {
  return call<AgentChangeResponse>(api, { method: "POST", path: to === "archive" ? "/agents/:id/archive" : "/agents/:id/restore", params: { id } });
}

/** `POST /ask` to Wright (no `agent`: Wright). */
export function askWright(api: StudioBridge, text: string): Promise<CallOutcome<AskResponse>> {
  return call<AskResponse>(api, { method: "POST", path: "/ask", body: { text } });
}
