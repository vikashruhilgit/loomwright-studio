// D119 through the real `SessionManager` gate: a lane coordinator's `lane-launch` reaches the slot hold only on the
// call's FINAL recorded allow in a real session. A dry run only narrows (manager.ts: "narrows this, never widens"), so a
// dry-run coordinator's `lane-launch` (a would-do entry, denied `dry_run`) never places Loomwright's hold, an outside
// write; nor does a call the policy denies. Before this fix the hold ran ahead of the dry-run classification (PR #502's
// review). `holdForLaneSlot` itself is mocked here (its own behaviour is d119-lane-slots.test.ts's); the gate, the
// policy, the dry-run branch and the recorded decisions are real, over the fake spawner/query in session-fakes.ts.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HookCallback, HookInput } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionManager } from "../src/sessions/index.js";
import type { ToolPolicy } from "../src/sessions/index.js";
import { Store } from "../src/store/index.js";
import { events } from "./loop-helpers.js";
import { fakeSessions, makePluginDir, startParams, stubProvider } from "./session-fakes.js";

const holds = vi.hoisted(() => [] as string[]);
vi.mock("../src/automate/lane-slots.js", async (importOriginal) => {
  const real = await importOriginal<typeof import("../src/automate/lane-slots.js")>();
  return {
    ...real,
    holdForLaneSlot: (_store: unknown, command: string) => {
      holds.push(command);
      return Promise.resolve({ kind: "none", why: "mocked" });
    },
  };
});

type Decision = { hookEventName: string; permissionDecision: string; permissionDecisionReason: string };

let tmp: string;
let store: Store;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-d119-gate-"));
  mkdirSync(join(tmp, "home"));
  store = new Store({ dataDir: join(tmp, "data") });
  holds.length = 0;
});

afterEach(() => {
  store.close();
  rmSync(tmp, { recursive: true, force: true });
});

const LAUNCH = "bash /opt/loomwright/scripts/automate-lanes.sh lane-launch /w/acme-lanes/automate-2026-12-17-000000/L3";
const COORDINATOR: ToolPolicy = { allowedTools: [], allowedBashPrefixes: ["bash /opt/loomwright/scripts/automate-lanes.sh"], loomwrightLaneCoordinator: true };

async function gateOf(policy: ToolPolicy, dryRun: boolean, toolName = "Bash"): Promise<(command: string) => Promise<Decision>> {
  const fakes = fakeSessions();
  const manager = new SessionManager(
    { store, authProvider: stubProvider(), loomwrightPath: makePluginDir(tmp), stopGraceMs: 10, baseEnv: { PATH: "/usr/bin" } },
    { ...fakes.deps, homeDir: join(tmp, "home"), now: () => new Date("2026-12-17T09:00:00.000Z") },
  );
  await manager.startSession(startParams(tmp, { policy, dryRun }));
  const hook = fakes.calls[fakes.calls.length - 1]?.options.hooks?.PreToolUse?.[0]?.hooks[0] as HookCallback;
  return async (command) => {
    const input = { hook_event_name: "PreToolUse", tool_name: toolName, tool_input: { command }, tool_use_id: "toolu_1", session_id: "s", transcript_path: "/dev/null", cwd: tmp } as unknown as HookInput;
    return ((await hook(input, "toolu_1", { signal: new AbortController().signal })) as { hookSpecificOutput: Decision }).hookSpecificOutput;
  };
}

describe("the slot hold runs only on a real session's final allow", () => {
  it("a real coordinator session's allowed lane-launch reaches the slot hold", async () => {
    const bash = await gateOf(COORDINATOR, false);
    expect((await bash(LAUNCH)).permissionDecision).toBe("allow");
    expect(holds).toEqual([LAUNCH]);
  });

  it("a lane-launch run through Monitor (a shell watch the coordinator policy admits) reaches the slot hold too", async () => {
    // The gate reads a Monitor's `command` as a Bash call (`shellCommandOf`), so the limit must hold for it as well
    // (PR #502's review: the hold had been keyed on the tool name, so a Monitor-run launch skipped the limit).
    const monitor = await gateOf({ ...COORDINATOR, allowedTools: ["Monitor"] }, false, "Monitor");
    expect((await monitor(LAUNCH)).permissionDecision).toBe("allow");
    expect(holds).toEqual([LAUNCH]);
  });

  it("a dry-run coordinator session's lane-launch is a would-do entry and places no hold", async () => {
    const bash = await gateOf(COORDINATOR, true);
    expect((await bash(LAUNCH)).permissionDecision).toBe("deny");
    expect(events(store, "tool_decision").map((e) => e.payload)).toEqual([expect.objectContaining({ decision: "deny", reason: "dry_run" })]);
    expect(holds).toEqual([]);
  });

  it("a lane-launch the policy denies, or a session that is not a lane coordinator, places no hold", async () => {
    const denied = await gateOf({ ...COORDINATOR, allowedBashPrefixes: ["echo"] }, false);
    expect((await denied(LAUNCH)).permissionDecision).toBe("deny");
    const plain = await gateOf({ allowedTools: [], allowedBashPrefixes: ["bash /opt/loomwright/scripts/automate-lanes.sh"] }, false);
    expect((await plain(LAUNCH)).permissionDecision).toBe("allow");
    expect(holds).toEqual([]);
  });
});
