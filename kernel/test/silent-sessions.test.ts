// A session that failed, ended silent (no words) or was cut short (`stop_reason` `max_tokens` or `refusal`), driven
// through every reader of a session's end: the real session manager over the fake CLI stream, then chat and delegation,
// a playbook's dry run, a playbook's run, a Loomwright command run and a requirement conversation (the coordinator's
// wake is in coordinator-wake.test.ts). Never the real SDK, a model or a process. `docs/evidence/failed-turn-audit.md`
// holds this file's run on the kernel before the fix.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readCredentialRejection, recordCredentialRejected } from "../src/auth/metadata.js";
import { brainMessageHandler, defaultWrightSettingsJson, wrightSettingsPath } from "../src/brain/index.js";
import type { BrainMessageRow } from "../src/brain/messages.js";
import { getCockpitRun, reconcileCockpitRuns, setCockpitMode, startCockpitAction } from "../src/loomwright/actions.js";
import type { CockpitActionDeps } from "../src/loomwright/actions.js";
import { PINNED_COCKPIT_CONTRACTS, resolveCockpitContract } from "../src/loomwright/cockpit-contract.js";
import { replyRequirementThread, requirementThreadView, startRequirementThread, threadTurns } from "../src/loomwright/requirement-threads.js";
import { appendEvent } from "../src/loop/internal.js";
import { enqueueEvent, getQueueRow, toQueuedEvent } from "../src/loop/queue.js";
import { runStep, runStepAsync } from "../src/loop/steps.js";
import type { EventContext } from "../src/loop/types.js";
import { latestDryRun } from "../src/playbooks/dry-run.js";
import { createPlaybook, playbooksContribution } from "../src/playbooks/index.js";
import { SessionManager } from "../src/sessions/index.js";
import { Store } from "../src/store/index.js";
import { contributedToolHandler } from "../src/tools/server.js";
import type { KernelToolContext } from "../src/tools/index.js";
import type { FakeCall } from "./session-fakes.js";
import { bashGate, fakeMsg, fakeSessions, makePluginDir, startParams, stubProvider } from "./session-fakes.js";

const NOW = new Date("2026-12-28T10:00:00.000Z");
const now = (): Date => NOW;
const MODEL = "claude-test-model";

const result = (over: Record<string, unknown>): SDKMessage => ({ type: "result", subtype: "success", is_error: false, result: "All done.", stop_reason: "end_turn", num_turns: 1, modelUsage: {}, ...over }) as unknown as SDKMessage;
const ENDS = {
  healthy: result({}),
  failed: result({ subtype: "error_during_execution", is_error: true, errors: ["boom"], result: undefined }),
  silent: result({ result: "" }),
  blank: result({ result: " \n\t " }),
  max_tokens: result({ stop_reason: "max_tokens", result: "Half of an ans" }),
  refusal: result({ stop_reason: "refusal", result: "I can" }),
} as const;
type End = keyof typeof ENDS;
const CUT = ["max_tokens", "refusal"] as const;
const SILENT = ["silent", "blank"] as const;

let tmp: string;
let dataDir: string;
let checkout: string;
let store: Store;

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "studio-silent-")));
  dataDir = join(tmp, "data");
  checkout = join(tmp, "widgets");
  mkdirSync(checkout);
  store = new Store({ dataDir });
  const file = wrightSettingsPath(dataDir);
  mkdirSync(join(file, ".."), { recursive: true });
  const settings = JSON.parse(defaultWrightSettingsJson()) as Record<string, unknown>;
  writeFileSync(file, JSON.stringify({ ...settings, model: MODEL, tool_policy: { status: "owner", allowedTools: ["Read"], allowedBashPrefixes: ["gh", "echo"] } }));
});

afterEach(() => {
  if (store.isOpen) store.close();
  vi.restoreAllMocks();
  rmSync(tmp, { recursive: true, force: true });
});

/** What the fake provider's credential is known by: a refusal is recorded against it. */
const FINGERPRINT = "00000000000000aa";

/** The real session manager over a fake CLI: each session does `before` through its gate, then ends as `messages` say. */
function manager(messages: readonly SDKMessage[], before?: (call: FakeCall) => Promise<unknown>) {
  const failures: unknown[] = [];
  const fakes = fakeSessions({
    script: (call) => {
      call.stream.push(fakeMsg.init(call.options.sessionId ?? call.options.resume ?? "unknown"));
      void (async () => {
        await new Promise((r) => setTimeout(r, 1));
        await before?.(call);
        for (const m of messages) call.stream.push(m);
        call.stream.end();
      })().catch((err: unknown) => failures.push(err));
    },
  });
  const sessions = new SessionManager({ store, authProvider: stubProvider({ credentialFingerprintOf: () => FINGERPRINT }), loomwrightPath: makePluginDir(tmp), stopGraceMs: 10, baseEnv: { PATH: "/usr/bin" } }, { ...fakes.deps, homeDir: tmp });
  return { sessions, fakes, failures };
}

const endedReason = (id: number): Record<string, unknown> =>
  JSON.parse(store.prepare<[number], string>("SELECT payload_json FROM events WHERE kind = 'session_status' AND session_id = ? ORDER BY id DESC LIMIT 1").pluck().get(id) ?? "null") as Record<string, unknown>;

/** Deliver one `message` event to the brain's handler. */
async function deliver(payload: Record<string, unknown>, sessions: SessionManager): Promise<number> {
  const { id } = enqueueEvent(store, { kind: "message", payload }, NOW);
  const row = getQueueRow(store, id);
  const ctx: EventContext = {
    event: toQueuedEvent(row as NonNullable<typeof row>, "message"),
    store,
    runStep: (name, fn, opts) => runStep(store, `event:${id}:${name}`, fn, opts),
    runStepAsync: (name, fn, opts) => runStepAsync(store, `event:${id}:${name}`, fn, opts),
    sessions,
  };
  await brainMessageHandler({ now, timeZone: () => "UTC", loomwright: () => ({ ok: false, reason: "not_installed (test)" }) })(ctx);
  return id;
}

// ---- The session manager -------------------------------------------------------------------------------------------

describe("the session manager", () => {
  const run = async (messages: readonly SDKMessage[], over = {}) => {
    const m = manager(messages);
    const h = await m.sessions.startSession(startParams(tmp, over));
    return { id: h.id, status: await h.done, text: await h.result };
  };

  it("a failed turn ends failed", async () => {
    expect(await run([ENDS.failed])).toMatchObject({ status: "failed", text: null });
  });

  it.each(CUT)("S1: a success result cut short (%s) ends failed, naming which", async (end) => {
    const r = await run([ENDS[end]]);
    expect(r).toMatchObject({ status: "failed", text: null });
    expect(endedReason(r.id)).toMatchObject({ to: "failed", reason: "result_cut_short", stop_reason: end });
  });

  it.each([undefined, null, "end_turn", "stop_sequence", "tool_use", "pause_turn", "model_context_window_exceeded", "something_new"])("stop_reason %s completes, as before", async (stop_reason) => {
    expect(await run([result({ stop_reason })])).toMatchObject({ status: "completed", text: "All done." });
  });

  it("only the deciding result counts: a cut-short one after it changes nothing", async () => {
    expect(await run([ENDS.healthy, ENDS.max_tokens])).toMatchObject({ status: "completed", text: "All done." });
  });

  it("with the input kept open the last result decides", async () => {
    expect(await run([ENDS.max_tokens, ENDS.healthy], { closeInputOnResult: false })).toMatchObject({ status: "completed", text: "All done." });
    expect(await run([ENDS.healthy, ENDS.max_tokens], { closeInputOnResult: false })).toMatchObject({ status: "failed", text: null });
  });

  it("a session that did speak is not silent: a later result with no words keeps the earlier ones", async () => {
    expect(await run([ENDS.healthy, ENDS.silent], { closeInputOnResult: false })).toMatchObject({ status: "completed", text: "All done." });
  });

  it("a silent session still completes: each reader judges it", async () => {
    expect(await run([ENDS.silent])).toMatchObject({ status: "completed", text: "" });
  });

  it.each(CUT)("AC-4: a resume whose first result is cut short (%s) is not tried again, and its credential counts as accepted", async (end) => {
    const m = manager([ENDS[end]]);
    recordCredentialRejected(store, "stub-provider", "owner@example.test", FINGERPRINT, "2026-12-28T00:00:00.000Z");
    const id = Number(store.prepare("INSERT INTO sessions (agent, status, model, sdk_session_id, cwd, auth_account, auth_provider, loomwright_path) VALUES ('wright', 'interrupted', ?, '00000000-0000-4000-8000-0000000000aa', ?, 'owner@example.test', 'stub-provider', ?)").run(MODEL, tmp, makePluginDir(tmp)).lastInsertRowid);
    const h = await m.sessions.resumeSession(id, { permissionMode: "default", cwd: tmp, policy: { allowedTools: [], allowedBashPrefixes: [] } });
    expect(await h.done).toBe("failed");
    expect(m.fakes.calls).toHaveLength(1);
    expect(endedReason(id)).toMatchObject({ reason: "result_cut_short", stop_reason: end });
    expect(readCredentialRejection(store, "stub-provider")).toBeUndefined();
  });
});

// ---- Chat and delegation -------------------------------------------------------------------------------------------

describe("chat and delegation", () => {
  const settled = async (queueId: number): Promise<BrainMessageRow> => {
    const read = () => store.prepare<[number], BrainMessageRow>("SELECT * FROM brain_messages WHERE queue_id = ?").get(queueId) as BrainMessageRow;
    await vi.waitFor(() => expect(["replied", "failed"]).toContain(read().status));
    return read();
  };
  const ask = async (end: End) => settled(await deliver({ agent: "wright", text: "hi" }, manager([ENDS[end]]).sessions));

  it("healthy replies; a failed turn fails the row", async () => {
    expect(await ask("healthy")).toMatchObject({ status: "replied", reply_text: "All done." });
    const failed = await ask("failed");
    expect(failed.status).toBe("failed");
    expect(failed.detail).toMatch(/^session_failed: /);
  });

  it.each(SILENT)("S2: a %s reply fails the row", async (end) => {
    const row = await ask(end);
    expect(row).toMatchObject({ status: "failed", reply_text: null });
    expect(row.detail).toMatch(/^session_completed_without_reply: /);
  });

  it.each(CUT)("S1: a reply cut short (%s) fails the row, and says so", async (end) => {
    const row = await ask(end);
    expect(row).toMatchObject({ status: "failed", reply_text: null });
    expect(row.detail).toMatch(/^session_cut_short: /);
  });

  it.each(["failed", "silent", "max_tokens"] as const)("a delegation that ended %s tells its sender that it failed, once", async (end) => {
    const id = await deliver({ agent: "wright", text: "review it", from_agent: "mason", depth: 1 }, manager([ENDS[end]]).sessions);
    await settled(id);
    const back = store.prepare<[], string>("SELECT payload_json FROM event_queue WHERE kind = 'message' AND json_extract(payload_json, '$.reply_to') IS NOT NULL").pluck().all();
    expect(back).toHaveLength(1);
    expect((JSON.parse(back[0] as string) as { text: string }).text).toMatch(/^Delegation to wright failed: /);
  });
});

// ---- Playbooks -----------------------------------------------------------------------------------------------------

function playbook(status: "draft" | "enabled") {
  const change = createPlaybook(store, { agent: "wright", name: "Tidy", intent: "Tidy the board.", trigger: { kind: "cron", spec: "0 9 * * *", tz: "UTC" }, priority: "normal", model: MODEL }, NOW);
  if (status === "enabled") store.prepare("UPDATE playbooks SET status = 'enabled' WHERE id = ?").run(change.playbook.id);
  return change.playbook.id;
}

describe("a playbook's dry run", () => {
  const dryRun = async (end: End, before?: (call: FakeCall) => Promise<unknown>) => {
    const id = playbook("draft");
    const m = manager([ENDS[end]], before);
    const caller = Number(store.prepare("INSERT INTO sessions (agent, status) VALUES ('wright', 'running')").run().lastInsertRowid);
    const tool = (playbooksContribution.tools ?? []).find((t) => t.name === "kernel_playbook_dry_run");
    if (tool === undefined) throw new Error("no dry-run tool");
    const ctx = { store, sessions: { startSession: (p) => m.sessions.startSession(p), stopSession: (s) => m.sessions.stopSession(s), getSession: (s) => m.sessions.getSession(s) }, sessionId: caller, now } as KernelToolContext;
    const answer = await contributedToolHandler(tool, ctx)({ id, idempotency_key: "k" });
    expect(answer.isError, answer.content[0]?.text).toBeUndefined();
    expect(m.failures).toEqual([]);
    return { ...(JSON.parse(answer.content[0]?.text ?? "null") as { status: string; summary: string }), turnOn: latestDryRun(store, id, 1) !== null };
  };

  it("healthy is done; a failed one is failed and does not let the playbook be turned on", async () => {
    expect(await dryRun("healthy")).toMatchObject({ status: "done", turnOn: true });
    expect(await dryRun("failed")).toMatchObject({ status: "failed", turnOn: false });
  });

  it.each(SILENT)("S3: a %s one that recorded nothing is failed, says why, and does not let the playbook be turned on", async (end) => {
    const r = await dryRun(end);
    expect(r).toMatchObject({ status: "failed", turnOn: false });
    expect(r.summary).toContain("without saying anything");
  });

  it.each(CUT)("S1: one cut short (%s) is failed and does not let the playbook be turned on", async (end) => {
    expect(await dryRun(end)).toMatchObject({ status: "failed", turnOn: false });
  });

  it("a silent one that recorded a call it would make is done, as before", async () => {
    expect(await dryRun("silent", (call) => bashGate(call, tmp)("gh pr comment 1 --body hi"))).toMatchObject({ status: "done", turnOn: true });
  });
});

describe("a playbook's run", () => {
  const run = async (end: End, before?: (call: FakeCall, session: number) => Promise<unknown>) => {
    const id = playbook("enabled");
    const m = manager([ENDS[end]], before === undefined ? undefined : (call) => before(call, store.prepare<[], number>("SELECT max(id) FROM sessions").pluck().get() as number));
    await deliver({ agent: "wright", playbook: id, version: 1, scheduled_at: NOW.toISOString() }, m.sessions);
    const read = () => store.prepare<[number], { status: string; result_json: string | null }>("SELECT status, result_json FROM playbook_runs WHERE playbook = ? ORDER BY id DESC LIMIT 1").get(id);
    await vi.waitFor(() => expect(read()?.status).not.toBe("running"));
    expect(m.failures).toEqual([]);
    const row = read();
    return { status: row?.status, result: JSON.parse(row?.result_json ?? "null") as Record<string, unknown> | null };
  };

  it("healthy is done; a failed one is failed", async () => {
    expect(await run("healthy")).toEqual({ status: "done", result: null });
    expect(await run("failed")).toEqual({ status: "failed", result: { error: "session_failed" } });
  });

  it.each(SILENT)("S4: a %s run with no allowed tool call is failed, and says so", async (end) => {
    const r = await run(end);
    expect(r.status).toBe("failed");
    expect(r.result?.error).toMatch(/^session_silent: /);
  });

  it("S4: a refused call is no work: a silent run with only one is failed", async () => {
    expect(await run("silent", (call) => bashGate(call, tmp)("curl https://example.test"))).toMatchObject({ status: "failed" });
  });

  it("a silent run that made an allowed call stays done, and notes that it reported nothing", async () => {
    const r = await run("silent", async (call) => expect(await bashGate(call, tmp)("echo hi")).toMatchObject({ permissionDecision: "allow" }));
    expect(r.status).toBe("done");
    expect(r.result?.note).toMatch(/reported nothing/);
  });

  it.each(["approval_required", "draft_mode"])("a silent run that left something with the owner (%s) stays done: a second run would leave it twice", async (reason) => {
    const r = await run("silent", async (_call, sessionId) => appendEvent(store, "tool_decision", { sessionId, taskId: null }, { tool: "Bash", decision: "deny", reason }, NOW.toISOString()));
    expect(r.status).toBe("done");
  });

  it.each(CUT)("S1: a run cut short (%s) is failed, and says so", async (end) => {
    const r = await run(end);
    expect(r.status).toBe("failed");
    expect(r.result?.error).toMatch(/^session_cut_short: /);
  });
});

// ---- Loomwright ----------------------------------------------------------------------------------------------------

const CONTRACT = resolveCockpitContract({ plugin_version: "18.3.0", commands: Object.keys(PINNED_COCKPIT_CONTRACTS["18.3.0"]?.commands ?? {}).map((name) => ({ name })) });

function cockpit(sessions: SessionManager): { deps: CockpitActionDeps; ws: number } {
  const ws = store.prepare<[string, string, string], number>("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, 'acme/widgets', ?, ?) RETURNING id").pluck().get(checkout, NOW.toISOString(), NOW.toISOString()) as number;
  const deps: CockpitActionDeps = {
    store,
    now,
    targetOf: (id) => (id === ws ? { workspace: { id: ws, path: checkout, repo: "acme/widgets" }, installPath: makePluginDir(tmp), contract: CONTRACT } : { error: "workspace_unknown", message: "no such saved workspace" }),
    sessions,
    wrightSettings: () => ({ model: MODEL, effort: "medium", permissionMode: "default" }),
    readRunState: () => ({ ok: true, runs: [], lock: { held: false, pid: null } }),
    killSwitchEngaged: () => false,
  };
  return { deps, ws };
}

describe("a Loomwright command run", () => {
  const run = async (end: End, before?: (call: FakeCall) => Promise<unknown>) => {
    const { deps, ws } = cockpit(manager([ENDS[end]], before).sessions);
    expect(setCockpitMode(store, CONTRACT, ws, { action: "backlog", mode: "auto" }, NOW).ok).toBe(true);
    const r = await startCockpitAction(deps, { workspaceId: ws, action: "backlog", startedBy: "owner" });
    if (!r.ok || r.mode !== "auto") throw new Error(JSON.stringify(r));
    return { deps, row: await r.done };
  };

  it("healthy is done; a failed one is failed", async () => {
    expect((await run("healthy")).row).toMatchObject({ status: "done", outcome: "completed: All done." });
  });

  it("a failed one is failed", async () => {
    expect((await run("failed")).row).toMatchObject({ status: "failed" });
  });

  it.each(SILENT)("S5: a %s one is failed, and says that it ended without saying what it did", async (end) => {
    expect((await run(end)).row).toMatchObject({ status: "failed", outcome: "the session ended without saying what it did" });
  });

  it("S5: the blocked: text stays in front", async () => {
    const { row } = await run("silent", (call) => bashGate(call, tmp)("curl https://example.test"));
    expect(row.status).toBe("failed");
    expect(row.outcome).toMatch(/^blocked: 1 tool call was denied .*; the session ended without saying what it did$/);
  });

  it.each(CUT)("S1: one cut short (%s) is failed, and says so", async (end) => {
    const { row } = await run(end);
    expect(row.status).toBe("failed");
    expect(row.outcome).toMatch(/cut off|declined/);
  });

  it("a run closed after a kernel restart, its words unknown, is done as before", async () => {
    const { deps, row } = await run("healthy");
    store.prepare("UPDATE loomwright_action_runs SET status = 'running', outcome = NULL, finished_at = NULL WHERE id = ?").run(row.id);
    reconcileCockpitRuns(deps);
    expect(getCockpitRun(store, row.id)).toMatchObject({ status: "done", outcome: "the session completed" });
  });
});

describe("a requirement conversation", () => {
  const run = async (end: End) => {
    execFileSync("git", ["-C", checkout, "init", "-q", "-b", "main"]);
    const { deps: actions, ws } = cockpit(manager([ENDS[end]], async () => {
      mkdirSync(join(checkout, ".supervisor", "requirements"), { recursive: true });
      writeFileSync(join(checkout, ".supervisor", "requirements", "2026-12-28-new.md"), "# New\n");
    }).sessions);
    const deps = { actions };
    const started = await startRequirementThread(deps, { workspaceId: ws, text: "swap shifts" });
    if (!started.ok) throw new Error(JSON.stringify(started));
    const thread = started.thread.id;
    await vi.waitFor(() => expect(threadTurns(store, thread)[0]?.status).not.toBe("running"));
    return { deps, thread, turn: threadTurns(store, thread)[0], files: requirementThreadView(deps, thread, checkout)?.files.map((f) => f.path) };
  };

  it("healthy is done", async () => {
    expect((await run("healthy")).turn).toMatchObject({ status: "done", reply: "All done." });
  });

  it("a failed one is failed", async () => {
    expect((await run("failed")).turn).toMatchObject({ status: "failed", reply: null });
  });

  it.each(SILENT)("S6: a %s turn is failed and says that no reply came; its files are listed and the owner can reply", async (end) => {
    const r = await run(end);
    expect(r.turn).toMatchObject({ status: "failed", reply: null });
    expect(r.turn?.outcome).toMatch(/no reply came/);
    expect(r.files).toEqual([".supervisor/requirements/2026-12-28-new.md"]);
    expect(await replyRequirementThread(r.deps, { threadId: r.thread, text: "go on" })).toMatchObject({ ok: true });
    await vi.waitFor(() => expect(threadTurns(store, r.thread)[1]?.status).toBe("failed"));
  });

  it.each(CUT)("S1: one cut short (%s) is failed, and says so", async (end) => {
    const { turn } = await run(end);
    expect(turn).toMatchObject({ status: "failed", reply: null });
    expect(turn?.outcome).toMatch(/cut off|declined/);
  });
});
