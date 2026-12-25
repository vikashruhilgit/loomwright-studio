// D217: the one-time ask (`kernel_access_request`), the owner's switch (`/wright/access`), and the tool the yes opens.
// Gate-level cases run the session manager with fakes and decide through `decideApproval` with the shipped applier, as
// `brain-skill-propose.test.ts` does. No model, no live session.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { HookCallback, HookInput } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readAgentSettings } from "../src/agents/index.js";
import { PAST_PROPOSED_TOOL_LISTS } from "../src/agents/past-tool-lists.js";
import { startApiServer } from "../src/api/index.js";
import { decideApproval, getApproval, listApprovals } from "../src/approvals/store.js";
import { ACCESS_REQUEST_FULL_NAME, LIVE_WORK_FULL_NAME, OPEN_SCREEN_FULL_NAME, accessDisplay, hasWrightAccess, wrightAccessTools } from "../src/brain/access.js";
import { brainMessageHandler } from "../src/brain/handler.js";
import { PROPOSED_ALLOWED_TOOLS, brainContribution, defaultWrightSettingsJson, wrightSettingsPath } from "../src/brain/index.js";
import { brainRoutes } from "../src/brain/routes.js";
import { SESSION_MARKER_HEADER } from "../src/console/away.js";
import type { ContributedRouteRequest } from "../src/features/contribution.js";
import { PHASE1_RESERVED, mergeContributions } from "../src/features/index.js";
import { EventLoop } from "../src/loop/loop.js";
import type { EventSessions } from "../src/loop/types.js";
import type { StartSessionParams } from "../src/sessions/index.js";
import { SessionManager } from "../src/sessions/manager.js";
import { Store } from "../src/store/index.js";
import { approvalApplierOf, heldToolCheckOf } from "../src/tools/server.js";
import type { KernelToolContext } from "../src/tools/server.js";
import { events } from "./loop-helpers.js";
import { fakeSessions, makePluginDir, stubProvider, unexpectedAbandon } from "./session-fakes.js";
import type { FakeCall } from "./session-fakes.js";

const NOW = new Date("2026-12-26T10:00:00.000Z");
const TOOLS = brainContribution.tools ?? [];
let tmp: string;
let dataDir: string;
let store: Store;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-wright-access-"));
  dataDir = join(tmp, "data");
  mkdirSync(join(tmp, "home"));
  store = new Store({ dataDir });
  const file = wrightSettingsPath(dataDir);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ ...(JSON.parse(defaultWrightSettingsJson()) as object), model: "claude-haiku-4-5" }));
});
afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

type Decision = { permissionDecision: string; permissionDecisionReason: string };

/** A session of `agent` with Wright's shipped tool list, behind the real gate. */
async function session(agent = "wright") {
  const fakes = fakeSessions();
  const toolSessions: KernelToolContext["sessions"] = { stopSession: (id: number) => manager.stopSession(id), getSession: (id: number) => manager.getSession(id) };
  const manager: SessionManager = new SessionManager(
    { store, authProvider: stubProvider(), loomwrightPath: makePluginDir(mkdtempSync(join(tmp, "p-"))), stopGraceMs: 10, baseEnv: { PATH: "/usr/bin" }, heldToolCheck: heldToolCheckOf(TOOLS, (sessionId) => ({ store, sessions: toolSessions, sessionId, now: () => NOW })) },
    { ...fakes.deps, homeDir: join(tmp, "home"), now: () => NOW },
  );
  await manager.startSession({ agent, prompt: "Hello.", model: "claude-haiku-4-5", permissionMode: "default", cwd: tmp, policy: { allowedTools: [...PROPOSED_ALLOWED_TOOLS], allowedBashPrefixes: [] }, closeInputOnResult: false });
  const hook = (fakes.calls.at(-1) as FakeCall).options.hooks?.PreToolUse?.[0]?.hooks[0] as HookCallback;
  const call = async (tool: string, input: unknown): Promise<Decision> => {
    const event = { hook_event_name: "PreToolUse", tool_name: tool, tool_input: input, tool_use_id: "toolu_1", session_id: "s", transcript_path: "/dev/null", cwd: tmp } as unknown as HookInput;
    return ((await hook(event, "toolu_1", { signal: new AbortController().signal })) as { hookSpecificOutput: Decision }).hookSpecificOutput;
  };
  return { call, ask: (key = "k1") => call(ACCESS_REQUEST_FULL_NAME, { access: "live_work", idempotency_key: key }) };
}
const decide = (id: number, decision: "once" | "always" | "deny") => decideApproval(store, { id, decision, by: "owner" }, NOW, approvalApplierOf(TOOLS));
const pending = () => listApprovals(store).filter((a) => a.status === "pending");
const route = async (method: "GET" | "PUT", body?: unknown) => {
  const found = brainContribution.routes?.find((r) => r.method === method && r.path === "/wright/access");
  if (found === undefined) throw new Error(`no ${method} /wright/access`);
  return found.handler({ store, params: {}, query: {}, body, now: () => NOW } as unknown as ContributedRouteRequest);
};
const state = async () => ((await route("GET")).body as { access: Record<string, unknown>[] }).access[0];

describe("the ask", () => {
  it("is held with the kernel's own words and two answers, and Allow gives it", async () => {
    const s = await session();
    expect((await s.ask()).permissionDecision).toBe("deny");
    const [card] = pending();
    expect(card).toMatchObject({ id: 1, requesting_agent: "wright", action: "kernel_access_request", display: accessDisplay("live_work"), choices: [{ label: "Allow", decision: "once" }, { label: "Not now", decision: "deny" }] });
    expect(card?.display?.split("\n")).toEqual([
      "Let Wright see live work",
      expect.stringMatching(/^Wright could: look at /) as string,
      expect.stringMatching(/^Wright still couldn't: start or stop work, answer a card, approve, send, merge, delete or spend\.$/) as string,
      "You can take this back in Settings, under Kernel. It works the same for typing and talking.",
    ]);
    expect(hasWrightAccess(store, "live_work")).toBe(false);
    expect(await state()).toEqual({ access: "live_work", given: false, changed_at: null, waiting_approval: 1, refused: false });
    expect(decide(1, "once").status).toBe("approved");
    expect(hasWrightAccess(store, "live_work")).toBe(true);
    expect(events(store, "wright_access_given").map((e) => e.payload)).toEqual([{ access: "live_work", by: "owner", approval_id: 1 }]);
    expect((await s.ask("k2")).permissionDecisionReason).toContain("already_given");
    // The Allow is itself a message to Wright, so the next turn, which has the tool, answers what was asked.
    const next = store.prepare<[], string>("SELECT payload_json FROM event_queue WHERE kind = 'message' AND source_ref = 'approval:1'").pluck().get();
    expect(JSON.parse(next ?? "{}")).toMatchObject({ agent: "wright", text: expect.stringContaining("kernel_live_work") as string });
    expect(pending()).toEqual([]);
  });

  it("asks for each access by itself: a Not now to one never answers the other (D219)", async () => {
    const s = await session();
    await s.ask();
    decide(1, "deny");
    await s.call(ACCESS_REQUEST_FULL_NAME, { access: "open_screens", idempotency_key: "o1" });
    expect(pending()[0]?.display?.split("\n")).toEqual([
      "Let Wright open screens",
      "Wright could: open any screen in this window when you ask.",
      "Wright still couldn't: press a button, approve, send, delete or spend.",
      "You can take this back in Settings, under Kernel. It works the same for typing and talking.",
    ]);
    decide(2, "once");
    expect([hasWrightAccess(store, "live_work"), hasWrightAccess(store, "open_screens")]).toEqual([false, true]);
    expect(wrightAccessTools(store)).toEqual([OPEN_SCREEN_FULL_NAME]);
  });

  it("takes no Always: the owner is asked for this one yes, never a standing one", async () => {
    await (await session()).ask();
    expect(() => decide(1, "always")).toThrow(/always/);
    expect(hasWrightAccess(store, "live_work")).toBe(false);
    expect(getApproval(store, 1)?.status).toBe("pending");
  });

  it("asks once: not while a card waits, and never again after Not now", async () => {
    const s = await session();
    await s.ask();
    expect((await s.ask("k2")).permissionDecisionReason).toContain("already_waiting");
    expect(decide(1, "deny").status).toBe("denied");
    expect((await (await session()).ask("k3")).permissionDecisionReason).toContain("owner_said_no");
    expect(pending()).toEqual([]);
    expect(await state()).toMatchObject({ given: false, refused: true, waiting_approval: null });
  });

  it("is Wright's alone, and a live-work read without the yes is stopped at the gate", async () => {
    expect((await (await session("mason")).ask()).permissionDecisionReason).toContain("not_lead");
    expect((await (await session()).call(LIVE_WORK_FULL_NAME, {})).permissionDecision).toBe("deny");
    expect(pending()).toEqual([]);
  });
});

describe("the owner's switch in Settings", () => {
  it("gives it, withdrawing a card that still asks, and takes it back for good", async () => {
    await (await session()).ask();
    expect(await route("PUT", { access: "live_work", given: true })).toMatchObject({ status: 200, body: { access: [{ given: true, waiting_approval: null, refused: false }, { access: "open_screens", given: false, refused: false }] } });
    expect(pending()).toEqual([]);
    expect(events(store, "approval_decided").at(-1)?.payload).toMatchObject({ settled_elsewhere: true });
    await route("PUT", { access: "live_work", given: true });
    expect(events(store, "wright_access_given")).toHaveLength(1);
    expect(await route("PUT", { access: "live_work", given: false })).toMatchObject({ body: { access: [{ given: false, refused: true }, {}] } });
    expect(events(store, "wright_access_taken_back").map((e) => e.payload)).toEqual([{ access: "live_work", by: "owner", approval_id: null }]);
    expect((await (await session()).ask("k9")).permissionDecisionReason).toContain("owner_said_no");
  });

  it.each([[undefined], [{}], [{ access: "everything", given: true }], [{ access: "live_work" }], [{ access: "live_work", given: "yes" }], [{ access: "live_work", given: true, by: "wright" }]])("refuses %j, writing nothing", async (body) => {
    expect(await route("PUT", body)).toMatchObject({ status: 400, body: { error: "invalid_body" } });
    expect(await state()).toMatchObject({ given: false, changed_at: null });
  });

  it("is refused to a kernel-started session by the API server, whatever client it claims; the read is not", async () => {
    const server = await startApiServer(
      {
        store,
        sessions: { stopAll: async () => [], abandonSession: unexpectedAbandon },
        loop: { start: () => {}, stop: async () => {} },
        authProviders: [stubProvider()],
        token: "t",
        routes: mergeContributions([brainContribution], PHASE1_RESERVED).routes,
      },
      { now: () => NOW },
    );
    try {
      const api = (method: string, path: string, headers: Record<string, string> = {}) =>
        fetch(`http://127.0.0.1:${server.port}${path}`, { method, headers: { Authorization: "Bearer t", "Content-Type": "application/json", ...headers }, ...(method === "PUT" ? { body: JSON.stringify({ access: "live_work", given: true }) } : {}) });
      const session = { [SESSION_MARKER_HEADER]: "1", "x-studio-client": "app" };
      expect((await api("PUT", "/wright/access", session)).status).toBe(403);
      // Another spelling is no route at all.
      expect((await api("PUT", "/wright/access/", session)).status).toBe(404);
      expect(hasWrightAccess(store, "live_work")).toBe(false);
      expect((await api("GET", "/wright/access", session)).status).toBe(200);
      expect((await api("PUT", "/wright/access")).status).toBe(200);
      expect(hasWrightAccess(store, "live_work")).toBe(true);
    } finally {
      await server.close();
    }
  });
});

describe("what the yes changes", () => {
  /** The tools and prompt of the session one message to Wright starts. */
  async function started(): Promise<StartSessionParams> {
    const got: StartSessionParams[] = [];
    const sessions = {
      startSession: async (params: StartSessionParams) => {
        got.push(params);
        throw new Error("stop here");
      },
    } as unknown as EventSessions;
    const loop = new EventLoop({ store, handlers: { message: brainMessageHandler({ loomwright: () => ({ ok: false, reason: "none" }), timeZone: () => "UTC", now: () => NOW }) }, sessions }, { now: () => NOW });
    const ask = brainRoutes.find((r) => r.method === "POST" && r.path === "/ask");
    await ask?.handler({ store, params: {}, query: {}, body: { text: "what is running?" }, now: () => NOW } as unknown as ContributedRouteRequest);
    await loop.tick();
    return got[0] as StartSessionParams;
  }

  it("the tool joins Wright's own chat only while it stands, and its settings file never changes", async () => {
    expect((await started()).policy.allowedTools).not.toContain(LIVE_WORK_FULL_NAME);
    await route("PUT", { access: "live_work", given: true });
    expect((await started()).policy.allowedTools).toContain(LIVE_WORK_FULL_NAME);
    const saved = readAgentSettings(dataDir, "wright");
    expect(saved.ok && saved.settings.policy.allowedTools).not.toContain(LIVE_WORK_FULL_NAME);
    await route("PUT", { access: "live_work", given: false });
    expect((await started()).policy.allowedTools).not.toContain(LIVE_WORK_FULL_NAME);
  });

  it("an unedited older tool list gains the ask, never the read", () => {
    const last = PAST_PROPOSED_TOOL_LISTS.at(-1) as readonly string[];
    expect(last).toHaveLength(35);
    expect(PROPOSED_ALLOWED_TOOLS.filter((t) => !last.includes(t))).toEqual([ACCESS_REQUEST_FULL_NAME]);
    expect([...PAST_PROPOSED_TOOL_LISTS, PROPOSED_ALLOWED_TOOLS].flat()).not.toContain(LIVE_WORK_FULL_NAME);
    expect([...PAST_PROPOSED_TOOL_LISTS, PROPOSED_ALLOWED_TOOLS].flat()).not.toContain(OPEN_SCREEN_FULL_NAME);
  });
});
