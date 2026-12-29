// D150: a decision on a card a cockpit action's session raised belongs to that action, never to Wright's chat.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { decideApproval, requestApproval } from "../src/approvals/store.js";
import { brainMessageHandler } from "../src/brain/handler.js";
import { defaultWrightSettingsJson, readWrightSettings, wrightSettingsPath } from "../src/brain/settings.js";
import { EventLoop } from "../src/loop/loop.js";
import type { EventSessions } from "../src/loop/types.js";
import { decideToolUse } from "../src/sessions/policy.js";
import { ACTION_CONTINUED_EVENT, ACTION_RELAY_EVENT, COCKPIT_RUN_SOURCE, cockpitActionsOf, continueRelayedCockpitRuns, getCockpitRun, relayCockpitDecision } from "../src/loomwright/actions.js";
import type { CockpitActionDeps, CockpitTarget } from "../src/loomwright/actions.js";
import { cockpitStartPolicy } from "../src/loomwright/action-policy.js";
import { PINNED_COCKPIT_CONTRACTS, resolveCockpitContract } from "../src/loomwright/cockpit-contract.js";
import type { SessionRow } from "../src/sessions/types.js";
import type { SessionHandle, StartSessionParams } from "../src/sessions/index.js";
import { Store } from "../src/store/index.js";
import { fakeEventSessions, flush } from "./session-fakes.js";

const NOW = new Date("2026-12-18T06:00:00.000Z");
const MODEL = "claude-haiku-4-5";
let tmp: string;
let dataDir: string;
let store: Store;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-d150-"));
  dataDir = join(tmp, "data");
  store = new Store({ dataDir });
  const file = wrightSettingsPath(dataDir);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ ...(JSON.parse(defaultWrightSettingsJson()) as object), model: MODEL }, null, 2)}\n`);
});
afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

function stubSessions(): { sessions: EventSessions; starts: StartSessionParams[] } {
  const starts: StartSessionParams[] = [];
  const sessions: EventSessions = {
    startSession: async (params) => {
      starts.push(params);
      const id = Number(store.prepare("INSERT INTO sessions (agent, status, model) VALUES (?, 'completed', ?)").run(params.agent, params.model).lastInsertRowid);
      return { id, sdkSessionId: `sdk-${id}`, pgid: undefined, done: Promise.resolve("completed"), result: Promise.resolve("ok") } as SessionHandle;
    },
    resumeSession: async () => {
      throw new Error("unexpected resumeSession");
    },
    getSession: () => undefined,
  };
  return { sessions, starts };
}

async function tick(sessions: EventSessions): Promise<void> {
  const handler = brainMessageHandler({ now: () => NOW, timeZone: () => "UTC", loomwright: () => ({ ok: false, reason: "not_installed (test)" }) });
  await new EventLoop({ store, handlers: { message: handler }, sessions }, { now: () => NOW }).tick();
  await flush();
}

const SCRIPT = "/opt/lw/scripts/setup-statusline.sh";
const COMMAND = `bash ${SCRIPT} apply`;

/** A cockpit action run (`/loomwright:setup statusline`) whose ended session held `COMMAND` as a card. */
function heldActionCard(): { runId: number; sessionId: number; approvalId: number } {
  const sessionId = Number(store.prepare("INSERT INTO sessions (agent, status, model) VALUES ('wright', 'completed', ?)").run(MODEL).lastInsertRowid);
  const at = NOW.toISOString();
  const runId = Number(
    store
      .prepare("INSERT INTO loomwright_action_runs (workspace_id, action, args, started_by, mode_at_start, approval_id, session_id, status, outcome, started_at, finished_at) VALUES (1, 'setup', ?, 'owner', 'manual', NULL, ?, 'done', 'completed: waiting for your approval', ?, ?)")
      .run(JSON.stringify({ args: ["statusline"] }), sessionId, at, at).lastInsertRowid,
  );
  const held = requestApproval(store, { agent: "wright", sessionId, action: "loomwright_step setup-statusline.sh apply: it writes settings", payload: { tool: "Bash", input: { command: COMMAND } }, source: "tool" }, NOW);
  return { runId, sessionId, approvalId: held.id };
}

describe("D150 reproduction: an approved card from a cockpit action's session", () => {
  it("starts no Wright chat session (main: a fresh chat turn whose own policy refuses the approved command)", async () => {
    const { approvalId, runId } = heldActionCard();
    const s = stubSessions();
    decideApproval(store, { id: approvalId, decision: "once", by: "owner" }, NOW);
    await tick(s.sessions);
    const chat = s.starts.filter((p) => p.continueFrom === undefined && p.prompt.includes(`approval ${approvalId}`));
    // Why that start is wrong: Wright's chat policy cannot run the step the owner approved.
    const settings = readWrightSettings(dataDir);
    if (settings.ok) expect(decideToolUse(settings.settings.policy, "Bash", { command: COMMAND }).decision).toBe("deny");
    expect(chat).toEqual([]);
    expect(s.starts).toEqual([]);
    // The decision is recorded for the run instead, once.
    const relayed = store.prepare("SELECT payload_json FROM events WHERE kind = ?").pluck().all(ACTION_RELAY_EVENT) as string[];
    expect(relayed.map((j) => JSON.parse(j))).toEqual([{ approval_id: approvalId, run_id: runId, decision: "approved" }]);
    expect(relayCockpitDecision(store, `approval:${approvalId}`, NOW)).toBe(true);
    expect(store.prepare("SELECT count(*) FROM events WHERE kind = ?").pluck().get(ACTION_RELAY_EVENT)).toBe(1);
  });

  it("is not the run's for a chat session, another source, or a pending card", () => {
    const chatSession = Number(store.prepare("INSERT INTO sessions (agent, status, model) VALUES ('wright', 'completed', ?)").run(MODEL).lastInsertRowid);
    const chat = requestApproval(store, { agent: "wright", sessionId: chatSession, action: "kernel_agent_create", payload: { what: "x" }, source: "tool" }, NOW);
    decideApproval(store, { id: chat.id, decision: "once", by: "owner" }, NOW);
    expect(relayCockpitDecision(store, `approval:${chat.id}`, NOW)).toBe(false);
    const { approvalId } = heldActionCard();
    expect(relayCockpitDecision(store, `approval:${approvalId}`, NOW)).toBe(false);
    expect(relayCockpitDecision(store, "telegram:1", NOW)).toBe(false);
    expect(relayCockpitDecision(store, null, NOW)).toBe(false);
  });
});

// ---- The continuation run ----------------------------------------------------------------------------------------

const ACTION = "product-owner";

function cockpitEnv(over: Partial<CockpitActionDeps> = {}) {
  const names = Object.keys(PINNED_COCKPIT_CONTRACTS["18.3.0"]!.commands);
  const contract = resolveCockpitContract({ plugin_version: "18.3.0", commands: names.map((name) => ({ name })) });
  const checkout = join(tmp, "widgets");
  mkdirSync(checkout, { recursive: true });
  const fake = fakeEventSessions({ firstId: 500 });
  const deps: CockpitActionDeps = {
    store,
    now: () => NOW,
    targetOf: (id) => (id === 1 ? ({ workspace: { id: 1, path: checkout, repo: "acme/widgets" }, installPath: join(tmp, "lw"), contract } satisfies CockpitTarget) : { error: "workspace_unknown", message: "no such saved workspace" }),
    sessions: fake.sessions,
    wrightSettings: () => ({ model: MODEL, permissionMode: "default" }),
    killSwitchEngaged: () => false,
    ...over,
  };
  const decl = cockpitActionsOf(contract).find((a) => a.name === ACTION)!.declaration!;
  return { deps, fake, checkout, policy: cockpitStartPolicy(decl, []).policy };
}

/** A command run of `ACTION` whose session ended `sessionStatus`. */
function askingRun(fake: ReturnType<typeof fakeEventSessions>, sessionStatus = "completed"): { runId: number; sessionId: number } {
  const sessionId = Number(store.prepare("INSERT INTO sessions (agent, status, model) VALUES ('wright', ?, ?)").run(sessionStatus, MODEL).lastInsertRowid);
  fake.rows.set(sessionId, { id: sessionId, agent: "wright", status: sessionStatus } as unknown as SessionRow);
  const at = NOW.toISOString();
  const envelope = JSON.stringify({ source: COCKPIT_RUN_SOURCE, kind: "command", args: [], input: {} });
  const runId = Number(
    store
      .prepare("INSERT INTO loomwright_action_runs (workspace_id, action, args, started_by, mode_at_start, approval_id, session_id, status, outcome, started_at, finished_at) VALUES (1, ?, ?, 'owner', 'manual', NULL, ?, 'done', 'completed: waiting for your approval', ?, ?)")
      .run(ACTION, envelope, sessionId, at, at).lastInsertRowid,
  );
  return { runId, sessionId };
}

/** Session `sessionId` held `command`; the owner decided its card `decision`, and the brain relayed it. */
function decidedCard(sessionId: number, decision: "once" | "deny" = "once", command = COMMAND): number {
  const held = requestApproval(store, { agent: "wright", sessionId, action: `loomwright_step ${command.split(" ").slice(1).join(" ").replace(/^.*\//, "")}: it writes settings`, payload: { tool: "Bash", input: { command } }, source: "tool" }, NOW);
  decideApproval(store, { id: held.id, decision, by: "owner" }, NOW);
  expect(relayCockpitDecision(store, `approval:${held.id}`, NOW)).toBe(true);
  return held.id;
}

/** A command run of `ACTION` whose session `sessionStatus` held `COMMAND`, the card decided `decision` and relayed. */
function relayedCard(fake: ReturnType<typeof fakeEventSessions>, decision: "once" | "deny" = "once", sessionStatus = "completed"): { runId: number; sessionId: number; approvalId: number } {
  const { runId, sessionId } = askingRun(fake, sessionStatus);
  return { runId, sessionId, approvalId: decidedCard(sessionId, decision) };
}

const SECOND = "bash /opt/lw/scripts/right-size.sh notes";

describe("D150: an approved card continues its command run", () => {
  it("starts one new run of the action, continuing the asking session under the command's policy, to run the approved command", async () => {
    const { deps, fake, checkout, policy } = cockpitEnv();
    const { runId, sessionId, approvalId } = relayedCard(fake);
    // D259: a box in the project only holds it back; the approval isn't used up.
    expect(continueRelayedCockpitRuns({ ...deps, runWaits: () => "Not now." })).toEqual([]);
    const [run] = continueRelayedCockpitRuns(deps);
    expect(run).toMatchObject({ action: ACTION, status: "running", started_by: "owner", mode_at_start: "manual", approval_id: approvalId });
    expect(run!.id).not.toBe(runId);
    await flush();
    expect(fake.started).toHaveLength(1);
    const params = fake.started[0]!;
    expect(params).toMatchObject({ agent: "wright", continueFrom: sessionId, cwd: checkout, model: MODEL, authUse: "run" });
    expect(params.policy).toEqual(policy);
    expect(params.prompt).toContain("The owner approved this held step in Studio: loomwright_step setup-statusline.sh apply");
    expect(params.prompt).toContain(COMMAND);
    // A card continues once.
    expect(continueRelayedCockpitRuns(deps)).toEqual([]);
    fake.end(500, "completed");
    await flush();
    await flush();
    expect(getCockpitRun(store, run!.id)?.status).toBe("done");
    expect(fake.started).toHaveLength(1);
  });

  it("two cards of one run share ONE continuation that runs both commands (live: the second failed, its session in use)", async () => {
    const { deps, fake } = cockpitEnv();
    const { sessionId } = askingRun(fake);
    const first = decidedCard(sessionId);
    const second = decidedCard(sessionId, "once", SECOND);
    const runs = continueRelayedCockpitRuns(deps);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ status: "running", approval_id: first });
    await flush();
    expect(fake.started).toHaveLength(1);
    expect(fake.started[0]).toMatchObject({ continueFrom: sessionId });
    expect(fake.started[0]!.prompt).toContain(COMMAND);
    expect(fake.started[0]!.prompt).toContain(SECOND);
    const taken = store.prepare("SELECT payload_json FROM events WHERE kind = ? ORDER BY id").pluck().all(ACTION_CONTINUED_EVENT) as string[];
    expect(taken.map((j) => JSON.parse(j).approval_id)).toEqual([first, second]);
    expect(continueRelayedCockpitRuns(deps)).toEqual([]);
  });

  it("a card decided while the chain's continuation runs waits for it, then continues the newest session", async () => {
    const { deps, fake } = cockpitEnv();
    const { sessionId } = askingRun(fake);
    decidedCard(sessionId);
    const [cont] = continueRelayedCockpitRuns(deps);
    await flush();
    const second = decidedCard(sessionId, "once", SECOND);
    expect(continueRelayedCockpitRuns(deps)).toEqual([]);
    fake.end(500, "completed");
    await flush();
    await flush();
    expect(getCockpitRun(store, cont!.id)?.status).toBe("done");
    const [next] = continueRelayedCockpitRuns(deps);
    expect(next).toMatchObject({ status: "running", approval_id: second });
    await flush();
    expect(fake.started).toHaveLength(2);
    expect(fake.started[1]).toMatchObject({ continueFrom: 500 });
    expect(fake.started[1]!.prompt).toContain(SECOND);
    expect(fake.started[1]!.prompt).not.toContain(COMMAND);
  });

  it("a card relayed before the chain's continuation has its session waits too (review: it forked a second resume)", async () => {
    const { deps, fake } = cockpitEnv();
    const { sessionId } = askingRun(fake);
    decidedCard(sessionId);
    const [cont] = continueRelayedCockpitRuns(deps);
    // No flush: the continuation's session has not started, so its row has no session_id yet.
    expect(getCockpitRun(store, cont!.id)?.session_id).toBeNull();
    decidedCard(sessionId, "once", SECOND);
    expect(continueRelayedCockpitRuns(deps)).toEqual([]);
    await flush();
    expect(fake.started).toHaveLength(1);
  });

  it("a continuation whose session never started does not block its chain", async () => {
    const { deps, fake } = cockpitEnv();
    const { sessionId } = askingRun(fake);
    decidedCard(sessionId);
    fake.sessions.startSession.mockRejectedValueOnce(new Error("not_resumable"));
    const [cont] = continueRelayedCockpitRuns(deps);
    await flush();
    await flush();
    expect(getCockpitRun(store, cont!.id)).toMatchObject({ status: "failed", session_id: null });
    decidedCard(sessionId, "once", SECOND);
    const [next] = continueRelayedCockpitRuns(deps);
    expect(next).toMatchObject({ status: "running" });
    await flush();
    expect(fake.started.at(-1)).toMatchObject({ continueFrom: sessionId });
  });

  it("waits while the asking session still runs, and starts once it has ended", async () => {
    const { deps, fake } = cockpitEnv();
    const { sessionId } = relayedCard(fake, "once", "running");
    expect(continueRelayedCockpitRuns(deps)).toEqual([]);
    fake.rows.set(sessionId, { id: sessionId, agent: "wright", status: "completed" } as unknown as SessionRow);
    expect(continueRelayedCockpitRuns(deps)).toHaveLength(1);
  });

  it("a denial continues nothing", () => {
    const { deps, fake } = cockpitEnv();
    relayedCard(fake, "deny");
    expect(continueRelayedCockpitRuns(deps)).toEqual([]);
    expect(fake.started).toHaveLength(0);
  });

  it("an asking session that can't be continued closes one failed run saying so; nothing starts", () => {
    const { deps, fake } = cockpitEnv();
    relayedCard(fake, "once", "interrupted");
    const [run] = continueRelayedCockpitRuns(deps);
    expect(run).toMatchObject({ status: "failed" });
    expect(run!.outcome).toMatch(/^not_continuable: the session that asked \(\d+\) is interrupted/);
    expect(continueRelayedCockpitRuns(deps)).toEqual([]);
    expect(fake.started).toHaveLength(0);
  });

  it.each(["orphaned", "abandoned"])("an asking session %s closes the not_continuable run too (review: orphaned waited forever)", (status) => {
    const { deps, fake } = cockpitEnv();
    relayedCard(fake, "once", status);
    const [run] = continueRelayedCockpitRuns(deps);
    expect(run).toMatchObject({ status: "failed" });
    expect(run!.outcome).toContain(`is ${status}`);
    expect(continueRelayedCockpitRuns(deps)).toEqual([]);
    expect(fake.started).toHaveLength(0);
  });

  it("an approval the brain never relayed (one from before this change) starts nothing", () => {
    const { deps, fake } = cockpitEnv();
    const { approvalId } = heldActionCard();
    decideApproval(store, { id: approvalId, decision: "once", by: "owner" }, NOW);
    expect(continueRelayedCockpitRuns(deps)).toEqual([]);
    expect(fake.started).toHaveLength(0);
  });
});
