// D313 (C3): a Requirements chat goes on after Studio stopped mid-answer. Fake session starts: no live session, no token.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { CockpitActionDeps } from "../src/loomwright/actions.js";
import { PINNED_COCKPIT_CONTRACTS, resolveCockpitContract } from "../src/loomwright/cockpit-contract.js";
import { drainWaitingRelays, listRequirementThreads, registerRequirementRelay, relayRequirementDecision, replyRequirementThread, startRequirementThread, threadTurns } from "../src/loomwright/requirement-threads.js";
import type { RequirementThreadDeps } from "../src/loomwright/requirement-threads.js";
import { appendEvent } from "../src/loop/internal.js";
import type { SessionRow, SessionStatus } from "../src/sessions/types.js";
import { Store } from "../src/store/store.js";
import { fakeEventSessions } from "./session-fakes.js";

const T0 = new Date("2026-12-30T10:00:00.000Z");
const COMMAND = "bash /opt/lw/scripts/automate-helpers.sh meta-publish --paths-from /tmp/p.txt --root /repo";

let tmp: string;
let store: Store;
let ws: number;
let fake: ReturnType<typeof fakeEventSessions>;
let deps: RequirementThreadDeps;

const flush = async (): Promise<void> => {
  for (let i = 0; i < 3; i++) await new Promise((r) => setImmediate(r));
};

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-d313-"));
  mkdirSync(join(tmp, "widgets"));
  store = new Store({ dataDir: join(tmp, "data") });
  store.pragma("foreign_keys = OFF");
  ws = store
    .prepare<[string, string, string], number>("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, 'acme/widgets', ?, ?) RETURNING id")
    .pluck()
    .get(join(tmp, "widgets"), T0.toISOString(), T0.toISOString()) as number;
  fake = fakeEventSessions({ firstId: 300 });
  deps = depsOf();
  registerRequirementRelay(store, () => deps);
});

afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

function depsOf(over: Partial<CockpitActionDeps> = {}): RequirementThreadDeps {
  const contract = resolveCockpitContract({ plugin_version: "18.3.0", commands: Object.keys(PINNED_COCKPIT_CONTRACTS["18.3.0"]!.commands).map((name) => ({ name })) });
  return {
    actions: {
      store,
      now: () => T0,
      targetOf: () => ({ workspace: { id: ws, path: join(tmp, "widgets"), repo: "acme/widgets" }, installPath: join(tmp, "lw"), contract }),
      sessions: fake.sessions,
      wrightSettings: () => ({ model: "claude-test-model", effort: "medium", permissionMode: "default" }),
      killSwitchEngaged: () => false,
      runWaits: () => undefined,
      ...over,
    },
  };
}

/** Studio stops hard and starts again: the same data, nothing in memory, and the session's row as the reaper leaves it. */
function restart(session: number, status: SessionStatus = "interrupted", over: Partial<SessionRow> = {}): void {
  const { dataDir } = store;
  store.close();
  store = new Store({ dataDir });
  store.pragma("foreign_keys = OFF");
  fake.rows.set(session, { ...(fake.rows.get(session) as SessionRow), status, ...over });
  deps = depsOf();
  registerRequirementRelay(store, () => deps);
}

async function thread(text = "Shift swaps for nurses"): Promise<number> {
  const started = await startRequirementThread(deps, { workspaceId: ws, text });
  if (!started.ok) throw new Error(started.message);
  return started.thread.id;
}

function approve(id: number, session: number): void {
  store
    .prepare("INSERT INTO approvals (id, requesting_agent, requesting_session, action, payload_json, status, decision) VALUES (?, 'wright', ?, 'publish the files', ?, 'approved', 'once')")
    .run(id, session, JSON.stringify({ tool: "Bash", input: { command: COMMAND } }));
}

const used = (id: number, session: number): void => void appendEvent(store, "approval_used", { sessionId: session, taskId: null }, { id, tool: "Bash" }, T0.toISOString());

describe("a chat Studio stopped in the middle of an answer", () => {
  it("starts nothing by itself, and goes on in the same conversation with the owner's next message", async () => {
    const id = await thread();
    restart(300);
    listRequirementThreads(deps, ws);
    await drainWaitingRelays(deps);
    expect(fake.started).toHaveLength(1);
    expect(fake.resumed).toHaveLength(0);

    expect(await replyRequirementThread(deps, { threadId: id, text: "Only within one ward" })).toMatchObject({ ok: true });
    expect(fake.started).toHaveLength(1);
    expect(fake.resumed).toHaveLength(1);
    const { id: session, prompt, cwd, policy } = fake.resumed[0]!;
    expect(session).toBe(300);
    expect(cwd).toBe(join(tmp, "widgets"));
    expect(policy).toEqual(fake.started[0]!.policy);
    // The words whose answer the owner never saw, then the new ones.
    expect(prompt).toContain("Shift swaps for nurses");
    expect(prompt).toContain("The owner's message:\nOnly within one ward");

    fake.end(300, "completed");
    await flush();
    expect(threadTurns(store, id).map((t) => [t.status, t.session_id])).toEqual([["lost", 300], ["done", 300]]);
    expect(listRequirementThreads(deps, ws)[0]?.session_ids).toEqual([300]);
    // From here it goes on as any chat does.
    await replyRequirementThread(deps, { threadId: id, text: "Good" });
    expect(fake.started[1]).toMatchObject({ continueFrom: 300 });
    expect(fake.started[1]!.prompt).not.toContain("Shift swaps for nurses");
  });

  it("one that stopped before its conversation began starts it again with the owner's words", async () => {
    const id = await thread();
    restart(300, "interrupted", { sdk_session_id: null });
    expect(await replyRequirementThread(deps, { threadId: id, text: "Only within one ward" })).toMatchObject({ ok: true });
    expect(fake.started[1]!.continueFrom).toBeUndefined();
    expect(fake.started[1]!.prompt).toContain('/loomwright:product-owner feature: "Shift swaps for nurses"');
    expect(fake.started[1]!.prompt).toContain("Only within one ward");
  });

  it("takes no message while the old session may still be running", async () => {
    const id = await thread();
    restart(300, "orphaned");
    expect(await replyRequirementThread(deps, { threadId: id, text: "Only within one ward" })).toMatchObject({ ok: false, error: "turn_running" });
    expect(threadTurns(store, id)).toHaveLength(1);
  });
});

describe("a step the owner approved", () => {
  it("in the stopped answer: it continues the chat, once", async () => {
    await thread();
    approve(71, 300);
    restart(300);
    expect(relayRequirementDecision(store, "approval:71", T0)).toBe(true);
    await drainWaitingRelays(deps);
    await drainWaitingRelays(deps);
    expect(fake.resumed).toHaveLength(1);
    expect(fake.resumed[0]!.prompt).toContain(COMMAND);
  });

  it("told to a turn that Studio stopped before the step ran: asked for again, not lost", async () => {
    const id = await thread();
    fake.end(300, "completed");
    await flush();
    approve(71, 300);
    relayRequirementDecision(store, "approval:71", T0);
    await drainWaitingRelays(deps);
    expect(fake.started).toHaveLength(2);
    restart(301);
    await drainWaitingRelays(deps);
    expect(fake.resumed.map((r) => r.id)).toEqual([301]);
    expect(fake.resumed[0]!.prompt).toContain(COMMAND);
    expect(threadTurns(store, id).map((t) => t.status)).toEqual(["done", "lost", "running"]);
  });

  it("told to a turn that Studio stopped after the step began: never asked for again", async () => {
    const id = await thread();
    fake.end(300, "completed");
    await flush();
    approve(71, 300);
    relayRequirementDecision(store, "approval:71", T0);
    await drainWaitingRelays(deps);
    used(71, 301);
    restart(301);
    await drainWaitingRelays(deps);
    expect(fake.resumed).toHaveLength(0);
    await replyRequirementThread(deps, { threadId: id, text: "Did it work?" });
    expect(fake.resumed).toHaveLength(1);
    expect(fake.resumed[0]!.prompt).not.toContain(COMMAND);
  });

  it("whose session could not start: kept for the owner's next message", async () => {
    const id = await thread();
    fake.end(300, "completed");
    await flush();
    approve(71, 300);
    fake.sessions.startSession.mockRejectedValueOnce(Object.assign(new Error("over the budget"), { code: "admission_refused" }));
    relayRequirementDecision(store, "approval:71", T0);
    await drainWaitingRelays(deps);
    expect(threadTurns(store, id).at(-1)).toMatchObject({ status: "failed" });
    await drainWaitingRelays(deps);
    expect(fake.started).toHaveLength(1);
    await replyRequirementThread(deps, { threadId: id, text: "Go on" });
    expect(fake.started[1]!.prompt).toContain(COMMAND);
  });
});
