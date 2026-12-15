// D94 (run automate-2026-12-09-005520, 2026-12-15 03:17Z): the owner's "Reply to the run" started coordinator session
// 605, a continuation of session 602's CLI conversation. Session 602 had left `wave-build` running in the background
// (task b4zcgplkx) when the kernel's hold ceiling closed its input. On the resume the CLI first delivered that task's
// `<task-notification>` (status `stopped`) as a turn of its own that ran no model call: `system/init`, then a `result`
// success with `num_turns: 0` and no usage. The kernel took that as the session's first result and closed the input.
// The CLI then ran the owner's reply as the next turn, with no input left to ask the kernel's PreToolUse gate: it refused
// both of the run's own 18.20.0 scripts ("The user doesn't want to take this action right now"), and no `tool_decision`
// was recorded for either.
//
// Probed on the real CLI the kernel ships (SDK 0.3.284, `probes/p20-resume-background-notification.mjs`,
// `docs/evidence/p20-resume-background-notification.md`): the same sequence, and with the input closed at that first
// result the prompt's Bash call never reached the hook. The synthetic result names no user message; the prompt's result
// names the prompt's uuid (`user_message_uuid`). Holding the input until that result let the call reach the hook and run.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HookCallback, HookInput, SDKMessage, SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SessionManager } from "../src/sessions/index.js";
import { answersPrompt } from "../src/sessions/manager.js";
import { Store } from "../src/store/index.js";
import { fakeMsg, fakeSessions, flush, makePluginDir, startParams, stubProvider } from "./session-fakes.js";
import type { FakeCall } from "./session-fakes.js";

let tmp: string;
let store: Store;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-delivery-turn-"));
  store = new Store({ dataDir: join(tmp, "data") });
});

afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

const CLI_REFUSAL = "The user doesn't want to take this action right now. STOP what you are doing and wait for the user to tell you how to proceed.";
const SCRIPTS = "/plugins/loomwright/18.20.0/scripts";
const RUN_FILE = "/work/loomwright/.supervisor/automate/automate-2026-12-09-005520.md";

const result = (fields: Record<string, unknown>): SDKMessage =>
  ({ type: "result", subtype: "success", is_error: false, result: "", modelUsage: {}, ...fields }) as unknown as SDKMessage;
/** The result the CLI streams for its delivery of an earlier session's unfinished background task: no turn, no user message. */
const deliveryResult = (): SDKMessage => result({ num_turns: 0, result: "", usage: { input_tokens: 0, output_tokens: 0 } });

/** A manager over a fake CLI that exits when its input ends, as the real one does. */
function setup() {
  const fakes = fakeSessions({ exitOnInputEnd: true });
  const manager = new SessionManager(
    { store, authProvider: stubProvider(), loomwrightPath: makePluginDir(tmp), stopGraceMs: 10, baseEnv: { PATH: "/usr/bin" } },
    fakes.deps,
  );
  return { fakes, manager };
}

/**
 * One Bash call as the real CLI makes it: the `tool_use`, then, while its input is open, the kernel's PreToolUse gate,
 * whose decision the `tool_result` follows. With the input closed the CLI cannot ask the gate and refuses the call itself
 * (probe p20).
 */
async function bashCall(call: FakeCall, id: string, command: string): Promise<void> {
  call.stream.push({
    type: "assistant",
    parent_tool_use_id: null,
    message: { role: "assistant", content: [{ type: "tool_use", id, name: "Bash", input: { command } }] },
  } as unknown as SDKMessage);
  await flush();
  let refused = true;
  let content = CLI_REFUSAL;
  if (!call.inputEnded()) {
    const hook = call.options.hooks?.PreToolUse?.[0]?.hooks[0] as HookCallback;
    const input = { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command }, tool_use_id: id, session_id: "s", transcript_path: "/dev/null", cwd: tmp } as unknown as HookInput;
    const out = (await hook(input, id, { signal: new AbortController().signal })) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } };
    refused = out.hookSpecificOutput.permissionDecision !== "allow";
    content = refused ? out.hookSpecificOutput.permissionDecisionReason : "ok";
  }
  call.stream.push({
    type: "user",
    parent_tool_use_id: null,
    message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, is_error: refused, content }] },
  } as unknown as SDKMessage);
  await flush();
}

const decisions = (sessionId: number): Record<string, unknown>[] =>
  store
    .prepare<[number], { payload_json: string }>("SELECT payload_json FROM events WHERE session_id = ? AND kind = 'tool_decision' ORDER BY id")
    .all(sessionId)
    .map((r) => JSON.parse(r.payload_json) as Record<string, unknown>);

describe("a resume's delivery turn does not close the prompt's input (D94)", () => {
  it("replays session 605: the reply's two run scripts reach the gate, each has a tool_decision, and the reply's result is the verdict", async () => {
    const { fakes, manager } = setup();
    const policy = { allowedTools: ["Read"], allowedBashPrefixes: [`bash ${SCRIPTS}/automate-next-step.sh`, `bash ${SCRIPTS}/automate-helpers.sh lane-status`] };
    // Session 602: the coordinator's turn that left wave-build in the background.
    const first = await manager.startSession(startParams(tmp, { policy }));
    fakes.calls[0]?.stream.push(result({ num_turns: 3, result: "Wave 6 is converted and wave-build is running in the background." }));
    expect(await first.done).toBe("completed");

    // Session 605: the owner's reply continues it.
    const reply = await manager.startSession(startParams(tmp, { policy, continueFrom: first.id, prompt: 'The owner replied to your last message: "Owner rulings for wave 6"' }));
    const call = fakes.calls[1];
    if (call === undefined) throw new Error("no reply call");
    // seq 1-2: the CLI's delivery of task b4zcgplkx (`stopped`), a turn with no model call. seq 3: the reply's turn.
    call.stream.push(fakeMsg.init(reply.sdkSessionId));
    call.stream.push(deliveryResult());
    await flush();
    // Before D94 the kernel closed the input here: the session ended and the CLI refused the reply's calls.
    expect(call.inputEnded()).toBe(false);
    expect(manager.getSession(reply.id)?.status).toBe("running");
    const promptUuid = call.prompts[0]?.uuid;
    expect(typeof promptUuid).toBe("string");
    call.stream.push(fakeMsg.init(reply.sdkSessionId));
    await bashCall(
      call,
      "toolu_01ExRGDaPdepX4kLEyLtzPqB",
      `bash ${SCRIPTS}/automate-next-step.sh --resume .supervisor/automate --run automate-2026-12-09-005520 --session-id auto-resume-20261215 --owner-command '/loomwright:automate --resume automate-2026-12-09-005520'`,
    );
    await bashCall(call, "toolu_015p75noc8i2xfo5RfoUBB2t", `bash ${SCRIPTS}/automate-helpers.sh lane-status ${RUN_FILE}`);
    expect(call.inputEnded()).toBe(false);
    call.stream.push(result({ num_turns: 3, result: "L17 fixed; wave 6 building.", user_message_uuid: promptUuid, user_message_uuids: [promptUuid] }));
    expect(await reply.done).toBe("completed");
    expect(await reply.result).toBe("L17 fixed; wave 6 building.");
    expect(call.inputEnded()).toBe(true);

    const recorded = decisions(reply.id);
    expect(recorded.map((d) => [d.tool_use_id, d.decision, d.reason])).toEqual([
      ["toolu_01ExRGDaPdepX4kLEyLtzPqB", "allow", "bash_prefix_allowed"],
      ["toolu_015p75noc8i2xfo5RfoUBB2t", "allow", "bash_prefix_allowed"],
    ]);
  });

  it("a result naming another user message does not close the input either", async () => {
    const { fakes, manager } = setup();
    const h = await manager.startSession(startParams(tmp));
    const call = fakes.calls[0];
    if (call === undefined) throw new Error("no call");
    call.stream.push(result({ num_turns: 1, result: "other", user_message_uuid: "11111111-1111-4111-8111-111111111111" }));
    await flush();
    expect(call.inputEnded()).toBe(false);
    call.stream.push(result({ num_turns: 1, result: "mine", user_message_uuids: [call.prompts[0]?.uuid] }));
    expect(await h.done).toBe("completed");
    expect(await h.result).toBe("mine");
  });

  it("a result from a CLI that names no user message still closes the input at once, as before", async () => {
    const { fakes, manager } = setup();
    const h = await manager.startSession(startParams(tmp));
    fakes.calls[0]?.stream.push(result({ num_turns: 1, result: "hi back" }));
    expect(await h.done).toBe("completed");
    expect(await h.result).toBe("hi back");
  });
});

describe("every tool call has a tool_decision (D94)", () => {
  it("a tool_result for a call the gate never saw is recorded as a not_gated deny", async () => {
    const { fakes, manager } = setup();
    const h = await manager.startSession(startParams(tmp));
    const call = fakes.calls[0];
    if (call === undefined) throw new Error("no call");
    call.stream.push({
      type: "assistant",
      parent_tool_use_id: null,
      message: { role: "assistant", content: [{ type: "tool_use", id: "toolu_ungated", name: "Bash", input: { command: "echo hi" } }] },
    } as unknown as SDKMessage);
    call.stream.push({
      type: "user",
      parent_tool_use_id: null,
      message: { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_ungated", is_error: true, content: CLI_REFUSAL }] },
    } as unknown as SDKMessage);
    await flush();
    // A gated call gets the gate's own decision and nothing more.
    await bashCall(call, "toolu_gated", "echo hi");
    call.stream.push(result({ num_turns: 2, result: "done" }));
    expect(await h.done).toBe("completed");
    expect(decisions(h.id).map((d) => [d.tool_use_id, d.tool, d.decision, d.reason])).toEqual([
      ["toolu_ungated", "Bash", "deny", "not_gated"],
      ["toolu_gated", "Bash", "allow", "bash_prefix_allowed"],
    ]);
  });
});

describe("answersPrompt", () => {
  const r = (fields: Record<string, unknown>): SDKResultMessage => result(fields) as SDKResultMessage;
  const mine = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  it("a result that names user messages answers the prompt only when it names the prompt's", () => {
    expect(answersPrompt(r({ num_turns: 2, user_message_uuid: mine }), mine)).toBe(true);
    expect(answersPrompt(r({ num_turns: 2, user_message_uuids: ["x", mine] }), mine)).toBe(true);
    expect(answersPrompt(r({ num_turns: 2, user_message_uuid: "x", user_message_uuids: ["x"] }), mine)).toBe(false);
  });
  it("an unnamed success that ran no turn is the CLI's own delivery turn; any other unnamed result counts", () => {
    expect(answersPrompt(r({ num_turns: 0 }), mine)).toBe(false);
    expect(answersPrompt(r({ num_turns: 1 }), mine)).toBe(true);
    expect(answersPrompt(r({}), mine)).toBe(true);
    // A resume whose conversation is gone (p17) fails before any turn: still the attempt's result.
    expect(answersPrompt(r({ subtype: "error_during_execution", is_error: true, num_turns: 0 }), mine)).toBe(true);
  });
});
