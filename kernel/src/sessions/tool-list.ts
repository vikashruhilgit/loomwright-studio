// What a session is told of its tools (D248). Two rules, both about what the model reads, never about what it may do:
// the gate still decides every call by its exact name (`./policy.ts`).
//
// 1. A session lists only the tools its policy could allow. Before, every session listed every kernel tool and every
//    built-in of the CLI, and the gate refused the ones it may not use. A Loomwright run is the exception: its list is
//    the CLI's own, because its commands, helpers and lanes were built and measured against that.
// 2. With many connection tools (Slack, ClickUp and so on), their descriptions load when the session asks for them, with
//    the Agent SDK's own `ToolSearch`. It can only find what rule 1 lists, so a search never shows a tool the owner didn't
//    allow. Studio's own tools and its few email tools are marked `alwaysLoad` (`../tools/server.ts`), so they never wait.
import type { ToolPolicy } from "./types.js";

/**
 * The session name prefix of an MCP connector's proxy tools (`mcp__kernel__`
 * plus the kernel's `kernel_mcp_`): the only names `mcpProxyToolsFor` may add
 * to a session's `allowedTools` (`#grantedProxyTools`).
 */
export const MCP_PROXY_SESSION_PREFIX = "mcp__kernel__kernel_mcp_";

/** The Agent SDK's tool that loads other tools' descriptions. */
export const TOOL_SEARCH = "ToolSearch";

/**
 * From how many connection tools their descriptions load on demand. One is 1,000 to 1,900 characters, so 20 are about
 * 14,000 tokens in every session that may use them. A crew member's handful is left loaded: it was given them for its
 * job and will use them, so a search would only add a step.
 */
export const ON_DEMAND_FROM = 20;

type Listed = Pick<ToolPolicy, "allowedTools" | "allowedBashPrefixes" | "loomwrightScripts" | "onlyAllowedTools">;

/** Whether a session under `policy` lists only the tools that policy could allow. */
export function listsOnlyAllowed(policy: Listed): boolean {
  return policy.onlyAllowedTools === true || (policy.loomwrightScripts ?? []).length === 0;
}

/** Whether a session under `policy` loads its connection tools' descriptions when it asks for them. */
export function loadsOnDemand(policy: Listed): boolean {
  return listsOnlyAllowed(policy) && policy.allowedTools.filter((t) => t.startsWith(MCP_PROXY_SESSION_PREFIX)).length >= ON_DEMAND_FROM;
}

/**
 * The SDK's `tools` for a session under `policy`: the CLI's built-in tools it lists. `undefined`: the CLI's own set.
 * `Bash` is allowed by its command prefixes, not by name, so a policy with one lists it.
 */
export function builtInTools(policy: Listed): string[] | undefined {
  if (!listsOnlyAllowed(policy)) return undefined;
  const bash = policy.allowedBashPrefixes.some((p) => p.trim() !== "") ? ["Bash"] : [];
  return [...new Set([...policy.allowedTools.filter((t) => !t.startsWith("mcp__")), ...bash, ...(loadsOnDemand(policy) ? [TOOL_SEARCH] : [])])];
}
