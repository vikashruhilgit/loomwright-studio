// How kernel tools reach a session (item 09): every launch, a start and every
// resume attempt, passes the Agent SDK's tool deferral off in the env given
// to `query()`, so the CLI offers each tool directly and never only through
// its `ToolSearch` meta-tool (which no policy lists). The setting was probed
// on SDK 0.3.284: docs/evidence/agent-sdk-tool-loading-probe.md. Over the fake
// spawner/query in session-fakes.ts: never the real SDK, a model or a process.
// Every launch also passes `strictMcpConfig` (D189), so no connector of the
// owner's claude.ai account loads: docs/evidence/d189-account-connectors-off.md.
// D248: a session lists only what its policy could allow, and with many connection tools the SDK's search is on, so
// their descriptions load when asked for: docs/evidence/d248-tools-on-demand.md.
// The variable is kernel-owned: a contract whose host switch names it is refused.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stripCredentialEnv } from "../src/auth/index.js";
import type { BaseEnv } from "../src/auth/index.js";
import { LoomwrightSessionError, SessionManager } from "../src/sessions/index.js";
import type { ResumeSessionParams, SessionManagerOptions } from "../src/sessions/index.js";
import type { ToolPolicy } from "../src/sessions/index.js";
import { MCP_PROXY_SESSION_PREFIX, ON_DEMAND_FROM } from "../src/sessions/tool-list.js";
import { Store } from "../src/store/index.js";
import { LISTING_CTX, kernelToolDefinitions } from "../src/tools/server.js";
import { fixtureContract, writeLoomwrightInstall } from "./fixtures/loomwright/helpers.js";
import { fakeSessions, makePluginDir, startParams, stubProvider } from "./session-fakes.js";

const SECRET = "sk-ant-test-secret-value";

let tmp: string;
let pluginDir: string;
const stores: Store[] = [];

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-tool-loading-"));
  pluginDir = makePluginDir(tmp);
});

afterEach(() => {
  for (const s of stores.splice(0)) s.close();
  rmSync(tmp, { recursive: true, force: true });
});

const resumeParams: ResumeSessionParams = {
  permissionMode: "default",
  cwd: "",
  policy: { allowedTools: ["Read"], allowedBashPrefixes: [] },
};

function setup(options: Partial<SessionManagerOptions> = {}, dataDirName = "data") {
  const dataDir = join(tmp, dataDirName);
  const store = new Store({ dataDir });
  stores.push(store);
  const fakes = fakeSessions();
  const manager = new SessionManager(
    { store, authProvider: stubProvider(), loomwrightPath: pluginDir, stopGraceMs: 10, baseEnv: { PATH: "/usr/bin" }, ...options },
    fakes.deps,
  );
  const stateDirOf = (id: number): string => join(dataDir, "loomwright-state", `session-${id}`);
  return { store, manager, stateDirOf, ...fakes };
}

async function refusal(p: Promise<unknown>): Promise<LoomwrightSessionError> {
  const err = await p.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(LoomwrightSessionError);
  return err as LoomwrightSessionError;
}

/** A start, a graceful shutdown (the row ends `interrupted`), then a resume: the two launches' env, in order. */
async function startThenResume(s: ReturnType<typeof setup>): Promise<{ id: number; envs: unknown[] }> {
  const handle = await s.manager.startSession(startParams(tmp));
  await vi.waitFor(() => expect(s.manager.getSession(handle.id)?.status).toBe("running"));
  await s.manager.stopAll({ mode: "shutdown" });
  expect(await handle.done).toBe("interrupted");
  const resumed = await s.manager.resumeSession(handle.id, { ...resumeParams, cwd: tmp });
  expect(resumed.id).toBe(handle.id);
  expect(s.calls).toHaveLength(2);
  expect(s.calls[0]?.options.resume).toBeUndefined();
  expect(s.calls[1]?.options.resume).toBe(s.manager.getSession(handle.id)?.sdk_session_id);
  await s.manager.stopAll();
  return { id: handle.id, envs: s.calls.map((c) => c.options.env) };
}

describe("the launch loads only the kernel's MCP servers (D189)", () => {
  it("a start and a resume both pass strictMcpConfig, with the kernel's own servers still attached", async () => {
    const servers = { kernel: { type: "stdio" as const, command: "never-run" } };
    const s = setup({ mcpServers: () => servers });
    await startThenResume(s);
    expect(s.calls.map((c) => [c.options.strictMcpConfig, c.options.settingSources, c.options.mcpServers])).toEqual([
      [true, [], servers],
      [true, [], servers],
    ]);
  });
});

describe("the launch turns the CLI's PowerShell tool off (D238)", () => {
  it("a start and a resume both name it in disallowedTools, and the kernel's switch wins over an inherited one", async () => {
    const passThrough = stubProvider({ buildEnv: (base) => ({ ...stripCredentialEnv(base), ANTHROPIC_API_KEY: SECRET }) });
    const s = setup({ authProvider: passThrough, baseEnv: { PATH: "/usr/bin", CLAUDE_CODE_USE_POWERSHELL_TOOL: "1" } });
    await startThenResume(s);
    expect(s.calls.map((c) => [c.options.disallowedTools, c.options.env?.["CLAUDE_CODE_USE_POWERSHELL_TOOL"]])).toEqual([
      [["PowerShell"], "0"],
      [["PowerShell"], "0"],
    ]);
  });
});

describe("the launch env turns the SDK's tool deferral off", () => {
  it("a start and a resume both pass ENABLE_TOOL_SEARCH=false, beside the auth env and the host switch", async () => {
    const s = setup();
    const { id, envs } = await startThenResume(s);
    const expected = {
      PATH: "/usr/bin",
      ANTHROPIC_API_KEY: SECRET,
      LOOMWRIGHT_HOST_MODE: "1",
      LOOMWRIGHT_HOST_STATE_DIR: s.stateDirOf(id),
      ENABLE_TOOL_SEARCH: "false", CLAUDE_CODE_USE_POWERSHELL_TOOL: "0",
    };
    expect(envs).toEqual([expected, expected]);
  });

  it("the kernel's value wins over ENABLE_TOOL_SEARCH=true inherited from the daemon's env, at a start and a resume", async () => {
    const seen: BaseEnv[] = [];
    // Like the real providers: the base env minus credentials, then the provider's own credential.
    const passThrough = stubProvider({
      buildEnv: (base) => {
        seen.push({ ...base });
        return { ...stripCredentialEnv(base), ANTHROPIC_API_KEY: SECRET };
      },
    });
    const s = setup({ authProvider: passThrough, baseEnv: { PATH: "/usr/bin", ENABLE_TOOL_SEARCH: "true" } });
    const { id, envs } = await startThenResume(s);
    // The provider saw the inherited value; the child gets the kernel's.
    expect(seen).toEqual([
      { PATH: "/usr/bin", ENABLE_TOOL_SEARCH: "true" },
      { PATH: "/usr/bin", ENABLE_TOOL_SEARCH: "true" },
    ]);
    const expected = {
      PATH: "/usr/bin",
      ENABLE_TOOL_SEARCH: "false", CLAUDE_CODE_USE_POWERSHELL_TOOL: "0",
      ANTHROPIC_API_KEY: SECRET,
      LOOMWRIGHT_HOST_MODE: "1",
      LOOMWRIGHT_HOST_STATE_DIR: s.stateDirOf(id),
    };
    expect(envs).toEqual([expected, expected]);
  });

  it("a contract whose host switch names ENABLE_TOOL_SEARCH is refused (loomwright_contract, contract_invalid): a start writes no row, a resume launches nothing and leaves the row interrupted", async () => {
    const contract = fixtureContract("valid");
    const hostSwitch = contract.host_switch as Record<string, unknown>;
    for (const field of ["env", "state_dir_env"] as const) {
      const naming = { ...contract, host_switch: { ...hostSwitch, [field]: "ENABLE_TOOL_SEARCH" } };
      // A start: refused before admission and before any row is written.
      const refusedInstall = writeLoomwrightInstall(join(tmp, "installs", `refused-${field}`), naming);
      const refused = setup({ loomwrightPath: refusedInstall }, `data-refused-${field}`);
      const startErr = await refusal(refused.manager.startSession(startParams(tmp)));
      expect([startErr.code, startErr.detail, startErr.path], field).toEqual(["loomwright_contract", "contract_invalid", refusedInstall]);
      expect(startErr.message).toContain(`host_switch.${field} must not name ENABLE_TOOL_SEARCH: a variable the kernel sets in every session's environment`);
      expect(refused.store.prepare("SELECT COUNT(*) AS n FROM sessions").get()).toEqual({ n: 0 });
      expect(refused.calls).toEqual([]);

      // A resume: the row's install turns bad after the start; nothing launches and the row keeps its status.
      const install = writeLoomwrightInstall(join(tmp, "installs", `resumed-${field}`));
      const s = setup({ loomwrightPath: install }, `data-resumed-${field}`);
      const handle = await s.manager.startSession(startParams(tmp));
      await vi.waitFor(() => expect(s.manager.getSession(handle.id)?.status).toBe("running"));
      await s.manager.stopAll({ mode: "shutdown" });
      expect(await handle.done).toBe("interrupted");
      writeLoomwrightInstall(install, naming);
      const resumeErr = await refusal(s.manager.resumeSession(handle.id, { ...resumeParams, cwd: tmp }));
      expect([resumeErr.code, resumeErr.detail, resumeErr.path], field).toEqual(["loomwright_contract", "contract_invalid", install]);
      expect(s.manager.getSession(handle.id)).toMatchObject({ status: "interrupted", loomwright_path: install });
      expect(s.calls).toHaveLength(1);
    }
  });
});

describe("a session lists only the tools it may use, and loads many connection tools on demand (D248)", () => {
  const connection = (n: number): string[] => Array.from({ length: n }, (_, i) => `${MCP_PROXY_SESSION_PREFIX}r_slack_t${i}`);
  const TASKS = "mcp__kernel__kernel_task_list";

  /** Start a session under `policy`; what the CLI was given, and what the kernel's server was told to offer. */
  async function launch(policy: ToolPolicy, granted: readonly string[] = [], more: { dryRun?: true } = {}) {
    const asked: (readonly string[] | undefined)[] = [];
    const s = setup(
      { mcpProxyToolsFor: () => granted, mcpServers: ({ only }) => (asked.push(only), { kernel: { type: "stdio" as const, command: "never-run" } }) },
      `data-${Math.random()}`,
    );
    const handle = await s.manager.startSession(startParams(tmp, { policy, ...more }));
    const call = s.calls[0]!;
    const gate = async (tool: string, input: Record<string, unknown> = {}) => {
      const hook = call.options.hooks?.PreToolUse?.[0]?.hooks[0];
      const out = await hook!(
        { hook_event_name: "PreToolUse", session_id: "x", transcript_path: "", cwd: tmp, tool_name: tool, tool_input: input, tool_use_id: `t-${tool}` } as never,
        `t-${tool}`,
        { signal: new AbortController().signal },
      );
      const answer = (out as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } }).hookSpecificOutput;
      return [answer.permissionDecision, answer.permissionDecisionReason];
    };
    return { ...s, handle, tools: call.options.tools, search: call.options.env?.["ENABLE_TOOL_SEARCH"], only: asked[0], gate };
  }

  it("lists the policy's own tools, built-in and kernel alike", async () => {
    const s = await launch({ allowedTools: ["Read", TASKS], allowedBashPrefixes: [] });
    expect([s.tools, s.only, s.search]).toEqual([["Read"], ["Read", TASKS], "false"]);
    await s.manager.stopAll();
  });

  it("lists Bash when only a command prefix allows it, and none for blank prefixes", async () => {
    const some = await launch({ allowedTools: ["Read"], allowedBashPrefixes: ["git status"] });
    const blank = await launch({ allowedTools: ["Read"], allowedBashPrefixes: [" "] });
    expect([some.tools, blank.tools]).toEqual([["Read", "Bash"], ["Read"]]);
    await some.manager.stopAll();
    await blank.manager.stopAll();
  });

  it("turns the search on from ON_DEMAND_FROM connection tools the owner granted, at a start and a resume", async () => {
    const below = await launch({ allowedTools: ["Read"], allowedBashPrefixes: [] }, connection(ON_DEMAND_FROM - 1));
    expect([below.tools, below.search]).toEqual([["Read"], "false"]);
    await below.manager.stopAll();

    const s = await launch({ allowedTools: ["Read"], allowedBashPrefixes: [] }, connection(ON_DEMAND_FROM));
    expect([s.tools, s.search]).toEqual([["Read", "ToolSearch"], "true"]);
    // The kernel's server is told exactly the allowed names, so a search can find no other.
    expect(s.only).toEqual(["Read", ...connection(ON_DEMAND_FROM)]);
    await vi.waitFor(() => expect(s.manager.getSession(s.handle.id)?.status).toBe("running"));
    await s.manager.stopAll({ mode: "shutdown" });
    await s.handle.done;
    await s.manager.resumeSession(s.handle.id, { ...resumeParams, cwd: tmp });
    expect([s.calls[1]?.options.tools, s.calls[1]?.options.env?.["ENABLE_TOOL_SEARCH"]]).toEqual([["Read", "ToolSearch"], "true"]);
    await s.manager.stopAll();
  });

  it("the gate lets the search run only where it is on, in a talk and a dry run too, and a found tool is still judged by name", async () => {
    const policy: ToolPolicy = { allowedTools: ["Read"], allowedBashPrefixes: [] };
    const on = await launch(policy, connection(ON_DEMAND_FROM));
    expect(await on.gate("ToolSearch", { query: "slack" })).toEqual(["allow", "tool_search"]);
    expect(await on.gate(`${MCP_PROXY_SESSION_PREFIX}r_slack_not_granted`)).toEqual(["deny", "tool_not_allowed"]);
    expect(await on.gate(connection(1)[0]!)).toEqual(["allow", "tool_allowed"]);
    expect(await on.gate("toolsearch")).toEqual(["deny", "tool_not_allowed"]);
    await on.manager.stopAll();

    const off = await launch(policy, connection(2));
    expect(await off.gate("ToolSearch", { query: "slack" })).toEqual(["deny", "tool_not_allowed"]);
    await off.manager.stopAll();

    const talk = await launch({ ...policy, onlyAllowedTools: true, talk: {} }, connection(ON_DEMAND_FROM));
    expect(await talk.gate("ToolSearch", { query: "slack" })).toEqual(["allow", "tool_search"]);
    await talk.manager.stopAll();

    // A dry run records what a call would do instead of running it; the search is no such call.
    const dry = await launch(policy, connection(ON_DEMAND_FROM), { dryRun: true });
    expect(await dry.gate("ToolSearch", { query: "slack" })).toEqual(["allow", "tool_search"]);
    await dry.manager.stopAll();
  });

  it("a Loomwright run keeps the CLI's own list and no search, however many connection tools it holds", async () => {
    const s = await launch({ allowedTools: ["Read"], allowedBashPrefixes: [], loomwrightScripts: ["automate-next-step.sh"] }, connection(ON_DEMAND_FROM));
    expect([s.tools, s.only, s.search]).toEqual([undefined, undefined, "false"]);
    expect(await s.gate("ToolSearch", { query: "slack" })).toEqual(["deny", "tool_not_allowed"]);
    await s.manager.stopAll();
  });

  it("only connection tools wait for the search: every other kernel tool is marked to load at once", () => {
    const shape = {};
    const extra = ["kernel_mcp_r_slack_read", "kernel_mcp_w_slack_send", "kernel_email_search"].map((name) => ({ name, description: name, shape, handler: () => null }));
    const marks = Object.fromEntries(kernelToolDefinitions(LISTING_CTX, extra).map((t) => [t.name, t._meta?.["anthropic/alwaysLoad"]]));
    expect(marks).toMatchObject({ kernel_task_list: true, kernel_email_search: true });
    expect([marks["kernel_mcp_r_slack_read"], marks["kernel_mcp_w_slack_send"]]).toEqual([undefined, undefined]);
  });
});
