// D93: the owner's "Update when ready". Live, 2026-12-13 (owner's store, read only): Update Loomwright refused for hours
// with "1 kernel session running": coordinator 549 (lw-manager) sat on its question card #166 ("Re-plan?"). The owner
// stopped it at 16:01:48Z (`owner_stop`, events 117486-117492); the kernel queued the Manager's stop wake
// `lw-manager-stop:549` at 16:01:50Z, Manager session 550 answered "Re-plan now" (`run_question_answered`, 117511) and
// queued `lw-manager-reply:549`, and coordinator 551 started at 16:03:14Z, so the update was refused again within two
// minutes (551 then held its input on background work until its 2-hour ceiling, 18:03:44Z). Each half is pinned here
// with the session manager, admission and the brain handler the kernel runs; no real CLI, Loomwright or `claude plugin`.
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAgent } from "../src/agents/charter-files.js";
import { decideApproval, getApproval, requestApproval } from "../src/approvals/store.js";
import { QUESTION_TOOLS, parseCatalog, setQuestionSettings } from "../src/automate/question-routing.js";
import type { CatalogRead } from "../src/automate/question-routing.js";
import { resetRunFileSweep, wakeManagersOnRunEvents } from "../src/automate/run-events.js";
import { AUTOMATE_RUN_KEY } from "../src/automate/run-sessions.js";
import type { RunStateRead } from "../src/automate/run-state.js";
import { brainMessageHandler, getBrainMessageByQueueId } from "../src/brain/index.js";
import type { LoomwrightSummary } from "../src/brain/index.js";
import { Budget } from "../src/budget/index.js";
import { loomwrightPart, registerLoomwrightCockpit } from "../src/console/loomwright.js";
import { allowedToolsForJobs, buildToolCatalogue } from "../src/features/catalogue.js";
import { admissionFor, agentLimitsFor } from "../src/kernel.js";
import { appendEvent } from "../src/loop/internal.js";
import { getQueueRow, toQueuedEvent } from "../src/loop/queue.js";
import { runStep, runStepAsync } from "../src/loop/steps.js";
import type { EventContext } from "../src/loop/types.js";
import { MARKETPLACE_UPDATE_ARGS, currentUpdateRun, isPluginUpdateStart, resetPluginUpdateForTests, setUnattendedUpdate, startPluginUpdate } from "../src/loomwright/plugin-update.js";
import type { PluginUpdateDeps, StepRun, UpdateRunner } from "../src/loomwright/plugin-update.js";
import {
  HOLD_ENDED_EVENT,
  HOLD_RESUME_REF,
  UPDATE_HOLD_FILE,
  cancelUpdateHold,
  holdSessions,
  readUpdateHold,
  startUpdateHold,
  stopForHold,
  updateHoldDue,
  updateHoldRefusal,
} from "../src/loomwright/update-hold.js";
import type { HoldDeps } from "../src/loomwright/update-hold.js";
import { resolvedPath } from "../src/protected-paths.js";
import { AdmissionRefusedError, SessionError } from "../src/sessions/index.js";
import { SessionManager } from "../src/sessions/index.js";
import { questionAction, questionPayload } from "../src/sessions/owner-question.js";
import { Store } from "../src/store/index.js";
import { fakeEventSessions, fakeSessions, makePluginDir, stubProvider } from "./session-fakes.js";

const T0 = new Date("2026-12-13T14:16:19.000Z");
const RUN = "automate-2026-12-09-005520";
const MANAGER = "lwm";
const CATALOG: CatalogRead = { ok: true, version: "18.18.0", rows: parseCatalog("AUT-REPLAN\tauto\tRe-plan now|Keep the plan\tp") };
const UNAVAILABLE: LoomwrightSummary = { ok: false, reason: "not_installed (test)" };
const IDLE: RunStateRead = { ok: true, runs: [], lock: { held: false, pid: null } };
const OK: StepRun = { exit: 0, signal: null, timed_out: false, spawn_error: null, output: "ok" };
const BIN = "/fake/bin/claude";

let tmp: string;
let store: Store;
let manager: SessionManager;
let checkout: string;
let memoryDir: string;
let ws: number;
let clock: Date;
let installedFile: string;
let marketFile: string;
let runState: RunStateRead;
let updates: string[];

function writeInstalled(version: string): void {
  writeFileSync(installedFile, JSON.stringify({ version: 2, plugins: { "loomwright@atelier": [{ scope: "user", installPath: `/x/${version}`, version }] } }));
}
function writeMarket(version: string): void {
  writeFileSync(marketFile, JSON.stringify({ name: "atelier", plugins: [{ name: "loomwright", source: "./loomwright", version }] }));
}

/** Plays Claude Code: the marketplace update publishes 18.19.0, the plugin update installs it. */
const runner: UpdateRunner = async (_file, args) => {
  updates.push(args.join(" "));
  if (args.join(" ") === MARKETPLACE_UPDATE_ARGS.join(" ")) writeMarket("18.19.0");
  else writeInstalled("18.19.0");
  return OK;
};

beforeEach(() => {
  resetRunFileSweep();
  clock = T0;
  updates = [];
  runState = IDLE;
  // Real: the session manager records a session's folder resolved (macOS's /var is /private/var).
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "studio-d93-")));
  store = new Store({ dataDir: join(tmp, "data") });
  const home = join(tmp, "home");
  mkdirSync(home);
  installedFile = join(tmp, "installed_plugins.json");
  marketFile = join(tmp, "marketplace.json");
  writeInstalled("18.18.0");
  writeMarket("18.18.0");
  checkout = join(tmp, "work", "loomwright");
  memoryDir = join(tmp, "memory", MANAGER);
  mkdirSync(join(checkout, ".supervisor", "automate"), { recursive: true });
  mkdirSync(memoryDir, { recursive: true });
  writeFileSync(join(checkout, ".supervisor", "automate", `${RUN}.md`), `# Automate Run: ${RUN} — all open backlog items (parallel 3)\n## Status: running\n## Run Config\n- parallel: 3\n`);
  ws = Number(store.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, 'o/r', ?, ?)").run(checkout, T0.toISOString(), T0.toISOString()).lastInsertRowid);
  const charter = {
    id: MANAGER,
    display_name: "LW Manager",
    avatar: { shape: "turtle", hue: "crew-teal" },
    persona: "The Manager for a Loomwright project.",
    duties: ["Keep track of the project's runs."],
    boundaries: ["Never merges."],
    model: "claude-sonnet-5-5",
    permission_mode: "default",
    tool_policy: { allowedTools: ["Read", ...allowedToolsForJobs(buildToolCatalogue(QUESTION_TOOLS), ["answer_run_questions"])], allowedBashPrefixes: [], never: ["gh_api_write"] },
    limits: { sessions_at_once: 1 },
    workspaces: [checkout],
  };
  expect(createAgent(store, store.dataDir, charter, { by: "owner" }, T0).ok).toBe(true);
  store.prepare("INSERT INTO loomwright_project_crew (workspace_id, manager, set_at) VALUES (?, ?, ?)").run(ws, MANAGER, T0.toISOString());
  store.prepare("INSERT INTO loomwright_action_modes (workspace_id, action, mode, set_at, set_by) VALUES (?, 'automate', 'ask', ?, 'owner')").run(ws, T0.toISOString());
  // Auto mode, as the live project: every stop wakes the Manager (D65).
  expect(setQuestionSettings(store, ws, { allowed_kinds: [], auto_mode: true }, CATALOG, new Date("2026-12-13T00:00:00.000Z"))).toEqual({ ok: true });
  const provider = stubProvider();
  const budget = new Budget({ store, authProvider: provider, agentLimits: agentLimitsFor(store.dataDir) }, { now: () => clock });
  const fakes = fakeSessions();
  manager = new SessionManager(
    {
      store,
      authProvider: provider,
      loomwrightPath: makePluginDir(tmp),
      stopGraceMs: 10,
      baseEnv: { PATH: "/usr/bin" },
      // As the kernel wires it (`kernel.ts`): the hold before the budget.
      admission: admissionFor(budget, provider.id, undefined, undefined, (request) => updateHoldRefusal(store, request, clock)),
    },
    { ...fakes.deps, homeDir: home, now: () => clock },
  );
});

afterEach(() => {
  resetPluginUpdateForTests(store);
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

function deps(over: Partial<HoldDeps> = {}): HoldDeps {
  return {
    store,
    now: () => clock,
    workspaces: () => [{ id: ws, path: checkout }],
    homeDir: () => tmp,
    env: { PATH: "/fake/bin", HOME: tmp },
    isExecutable: (p) => p === BIN,
    readRunState: () => runState,
    killSwitchEngaged: () => false,
    installedPluginsPath: installedFile,
    marketplacePath: marketFile,
    runner,
    checkVersionNow: () => null,
    stopSession: (id, options) => manager.stopSession(id, options),
    ...over,
  };
}

const startParams = (cwd: string, extra: Record<string, unknown> = {}) => ({
  agent: MANAGER,
  prompt: "/loomwright:automate --resume " + RUN,
  model: "claude-sonnet-5-5",
  permissionMode: "default" as const,
  cwd,
  policy: { allowedTools: ["Read"], allowedBashPrefixes: [] },
  ...extra,
});

/** A live coordinator started through the session manager, recorded as the `automate-run` step records a kernel run launch. */
async function coordinator(): Promise<number> {
  const handle = await manager.startSession(startParams(checkout));
  const q = Number(
    store
      .prepare("INSERT INTO event_queue (kind, payload_json, status) VALUES ('message', ?, 'done')")
      .run(JSON.stringify({ agent: MANAGER, [AUTOMATE_RUN_KEY]: { kind: "resume", run_id: RUN, checkout, repo: "o/r", workspace_id: ws, started_by: "owner" } })).lastInsertRowid,
  );
  store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: handle.id }));
  store
    .prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(resolvedPath(checkout), RUN, handle.id, MANAGER, "/loomwright:automate --backlog b --parallel 3", T0.toISOString());
  return handle.id;
}

/** The coordinator's own question card (#166's shape), held for the owner. */
function parkOnQuestion(session: number): number {
  const qs = [{ question: "L10 has a question open. Re-plan?", header: "AUT-REPLAN", multiSelect: false, options: [{ label: "Re-plan now", description: "" }, { label: "Keep the plan", description: "" }] }];
  return requestApproval(store, { agent: MANAGER, sessionId: session, action: questionAction(qs), payload: questionPayload(qs), source: "rail" }, clock).id;
}

/** What the session manager does with a parked question when its session ends: the kernel withdraws the card. */
function withdrawIfPending(card: number): void {
  if (getApproval(store, card)?.status === "pending") decideApproval(store, { id: card, decision: "deny", by: "kernel" }, clock);
}

const queue = (like: string): { id: number; source_ref: string; payload_json: string }[] =>
  store.prepare<[string], { id: number; source_ref: string; payload_json: string }>("SELECT id, source_ref, payload_json FROM event_queue WHERE source_ref LIKE ? ORDER BY id").all(like);
const runLaunchesQueued = (): number =>
  store.prepare<[], number>(`SELECT COUNT(*) FROM event_queue WHERE status = 'pending' AND json_extract(payload_json, '$.${AUTOMATE_RUN_KEY}') IS NOT NULL`).pluck().get() as number;
const managerSessions = (): number[] => store.prepare<[string], number>("SELECT id FROM sessions WHERE agent = ? ORDER BY id").pluck().all(MANAGER);
const lastReason = (id: number): unknown =>
  (JSON.parse(store.prepare<[number], string>("SELECT payload_json FROM events WHERE kind = 'session_status' AND session_id = ? ORDER BY id DESC LIMIT 1").pluck().get(id) ?? "{}") as { reason?: unknown }).reason;

function eventCtx(id: number): EventContext {
  const row = getQueueRow(store, id);
  return {
    event: toQueuedEvent(row as NonNullable<typeof row>, "message"),
    store,
    runStep: (name, fn, opts) => runStep(store, `event:${id}:${name}`, fn, opts),
    // As the event loop does (`../src/loop/loop.ts`): an admission refusal releases the step, so a redelivery runs it again.
    runStepAsync: (name, fn, opts) => runStepAsync(store, `event:${id}:${name}`, fn, { ...opts, noEffect: (err) => err instanceof AdmissionRefusedError || (opts?.noEffect?.(err) ?? false) }),
    sessions: manager,
  };
}

async function deliver(id: number): Promise<unknown> {
  try {
    await brainMessageHandler({ now: () => clock, timeZone: () => "UTC", loomwright: () => UNAVAILABLE })(eventCtx(id));
    return undefined;
  } catch (err) {
    return err;
  }
}

describe("the live chain, reproduced: the owner's plain Stop of a parked coordinator wakes the Manager", () => {
  it("with no hold, stopping coordinator 549 queues lw-manager-stop:549, and its delivery starts a Manager session", async () => {
    const coord = await coordinator();
    const card = parkOnQuestion(coord);
    clock = new Date("2026-12-13T16:01:47.283Z");
    expect(await manager.stopSession(coord, { mode: "stop" })).toBe("stopped");
    withdrawIfPending(card);
    expect(lastReason(coord)).toBe("owner_stop");
    wakeManagersOnRunEvents(store, clock, CATALOG);
    const [wake] = queue(`lw-manager-stop:${coord}`);
    expect(wake).toBeDefined();
    expect(await deliver((wake as { id: number }).id)).toBeUndefined();
    expect(managerSessions()).toHaveLength(2);
  });
});

describe("D93: stopping a parked coordinator during the hold wakes no Manager and relaunches no coordinator", () => {
  it("holds, stops 549 for the hold, and nothing starts until the update is in; then the run alone resumes, once", async () => {
    const coord = await coordinator();
    const card = parkOnQuestion(coord);
    // The update is refused: the parked coordinator is a kernel session running in the workspace.
    expect(holdSessions(store, [{ id: ws, path: checkout }], () => runState)).toEqual([
      expect.objectContaining({ id: coord, waiting: "question", card: { id: card, action: expect.any(String) }, run_id: RUN, stoppable: true, why_not: null }),
    ]);
    expect(updateHoldDue(deps())).toEqual({ kind: "none" });
    expect(startUpdateHold(deps())).toEqual({ ok: true });
    expect(updateHoldDue(deps())).toMatchObject({ kind: "waiting", reason: expect.stringContaining("1 kernel session running") });

    clock = new Date("2026-12-13T16:01:47.283Z");
    expect(await stopForHold(deps(), coord)).toEqual({ ok: true });
    withdrawIfPending(card);
    expect(manager.getSession(coord)?.status).toBe("stopped");
    expect(lastReason(coord)).toBe("update_hold");
    expect(readUpdateHold(store.dataDir)?.stopped).toEqual([{ session: coord, agent: MANAGER, checkout, run_id: RUN, at: clock.toISOString() }]);

    // No Manager stop wake: the sweep skips a hold stop.
    clock = new Date("2026-12-13T16:01:50.724Z");
    wakeManagersOnRunEvents(store, clock, CATALOG);
    expect(queue("lw-manager-stop:%")).toEqual([]);
    // Any other Manager wake waits in the queue (parked, no session), and so does any relaunch in the checkout: the
    // Manager's reply (`lw-manager-reply:549` -> coordinator 551, live) would be a run start there.
    const sessionsBefore = managerSessions();
    await expect(manager.startSession(startParams(memoryDir, { besideRuns: true }))).rejects.toMatchObject({ reason: "update_hold" });
    const relaunch = await manager.startSession(startParams(checkout)).catch((e: unknown) => e);
    expect(relaunch).toBeInstanceOf(AdmissionRefusedError);
    expect(relaunch).toMatchObject({ reason: "update_hold", retryAt: new Date(clock.getTime() + 60_000).toISOString() });
    expect(managerSessions()).toEqual(sessionsBefore);
    expect(runLaunchesQueued()).toBe(0);
    // The owner still talks to their Manager (its own folder, not a wake): admitted.
    const chat = await manager.startSession(startParams(memoryDir));
    await manager.stopSession(chat.id, { mode: "stop" });

    // The quiet point: the hold installs with the same two commands, then lifts.
    clock = new Date("2026-12-13T16:02:00.000Z");
    expect(updateHoldDue(deps())).toEqual({ kind: "installing" });
    expect(updateHoldDue(deps())).toEqual({ kind: "installing" });
    await expect.poll(() => currentUpdateRun(store)?.state).toBe("updated");
    expect(currentUpdateRun(store)?.by).toBe("hold");
    expect(updates).toEqual(["plugin marketplace update atelier", "plugin update loomwright@atelier"]);
    expect(updateHoldDue(deps())).toEqual({ kind: "lifted", reason: "installed" });
    expect(existsSync(join(store.dataDir, UPDATE_HOLD_FILE))).toBe(false);

    // Exactly one resume of the run, the coordinator's own launch attribution; still no Manager stop wake.
    const resumes = queue(`${HOLD_RESUME_REF}:%`);
    expect(resumes).toHaveLength(1);
    expect(JSON.parse((resumes[0] as { payload_json: string }).payload_json)).toEqual({
      agent: MANAGER,
      [AUTOMATE_RUN_KEY]: { kind: "resume", run_id: RUN, checkout, repo: "o/r", workspace_id: ws, started_by: "owner" },
    });
    wakeManagersOnRunEvents(store, clock, CATALOG);
    expect(queue("lw-manager-stop:%")).toEqual([]);
    const ended = store.prepare<[string], string>("SELECT payload_json FROM events WHERE kind = ?").pluck().all(HOLD_ENDED_EVENT);
    expect(ended.map((p) => JSON.parse(p) as unknown)).toEqual([
      expect.objectContaining({ reason: "installed", state: "updated", before: "18.18.0", after: "18.19.0", resumed: [{ session: coord, run_id: RUN, queue_id: resumes[0]?.id }] }),
    ]);
    // Starts in the checkout are admitted again.
    const after = await manager.startSession(startParams(checkout));
    expect(manager.getSession(after.id)?.status).not.toBe("failed");
  });

  it("a wake the owner's plain Stop queued during the hold waits parked; once the hold lifts it is delivered as before", async () => {
    const coord = await coordinator();
    const card = parkOnQuestion(coord);
    expect(startUpdateHold(deps())).toEqual({ ok: true });
    expect(await manager.stopSession(coord, { mode: "stop" })).toBe("stopped");
    withdrawIfPending(card);
    wakeManagersOnRunEvents(store, clock, CATALOG);
    const [wake] = queue(`lw-manager-stop:${coord}`);
    expect(wake).toBeDefined();
    const id = (wake as { id: number }).id;
    expect(await deliver(id)).toMatchObject({ reason: "update_hold" });
    expect(getBrainMessageByQueueId(store, id)?.status).toBe("parked");
    expect(managerSessions()).toEqual([coord]);
    expect(cancelUpdateHold(deps())).toEqual({ ok: true });
    expect(await deliver(id)).toBeUndefined();
    expect(managerSessions()).toHaveLength(2);
  });
});

describe("admission while the hold is on", () => {
  it("refuses a start inside a saved workspace (a subfolder too) and a Manager wake; admits elsewhere; nothing without a hold", () => {
    const req = (cwd: string, besideRuns?: boolean) => ({ cwd, ...(besideRuns === undefined ? {} : { besideRuns }) });
    expect(updateHoldRefusal(store, req(checkout), clock)).toBeUndefined();
    expect(startUpdateHold(deps())).toEqual({ ok: true });
    expect(updateHoldRefusal(store, req(checkout), clock)).toEqual({ admitted: false, reason: "update_hold", retryAt: new Date(clock.getTime() + 60_000).toISOString() });
    expect(updateHoldRefusal(store, req(join(checkout, ".claude", "worktrees", "x")), clock)).toMatchObject({ reason: "update_hold" });
    expect(updateHoldRefusal(store, req(memoryDir, true), clock)).toMatchObject({ reason: "update_hold" });
    expect(updateHoldRefusal(store, req(memoryDir), clock)).toBeUndefined();
    expect(updateHoldRefusal(store, req(`${checkout}-other`), clock)).toBeUndefined();
  });
});

describe("what the hold waits for, and the owner's stop", () => {
  it("names a session whose turn ended but whose background work holds it open (D68), and refuses to stop one mid-turn", async () => {
    const coord = await coordinator();
    expect(holdSessions(store, [{ id: ws, path: checkout }])[0]).toMatchObject({ waiting: "working", stoppable: false });
    expect(startUpdateHold(deps())).toEqual({ ok: true });
    expect(await stopForHold(deps(), coord)).toMatchObject({ ok: false, error: "not_stoppable" });
    appendEvent(store, "session_input_held", { sessionId: coord, taskId: null }, { tasks: ["bwvz3bsjj"], ceiling_ms: 7_200_000 }, "2026-12-13T16:03:44.631Z");
    expect(holdSessions(store, [{ id: ws, path: checkout }])[0]).toMatchObject({ waiting: "background", since: "2026-12-13T16:03:44.631Z", stoppable: true });
    expect(await stopForHold(deps(), coord)).toEqual({ ok: true });
    expect(lastReason(coord)).toBe("update_hold");
  });

  it("refuses a stop with no hold, and a session that is not a kernel run session is listed but never stopped", async () => {
    const plain = await manager.startSession(startParams(checkout));
    const card = requestApproval(store, { agent: MANAGER, sessionId: plain.id, action: "Push?", payload: {}, source: "rail" }, clock).id;
    expect(await stopForHold(deps(), plain.id)).toMatchObject({ ok: false, error: "no_hold" });
    expect(startUpdateHold(deps())).toEqual({ ok: true });
    expect(holdSessions(store, [{ id: ws, path: checkout }])[0]).toMatchObject({ waiting: "question", card: { id: card }, stoppable: false, why_not: expect.stringContaining("not a kernel run session") });
    expect(await stopForHold(deps(), plain.id)).toMatchObject({ ok: false, error: "not_stoppable" });
    expect(manager.getSession(plain.id)?.status).toBe("running");
  });

  it("the stop's reason goes with the owner's Stop only", async () => {
    const s = await manager.startSession(startParams(memoryDir));
    await expect(manager.stopSession(s.id, { reason: "update_hold" })).rejects.toBeInstanceOf(SessionError);
    await expect(manager.stopSession(s.id, { mode: "kill", reason: "update_hold" })).rejects.toMatchObject({ code: "invalid_params" });
    expect(manager.getSession(s.id)?.status).toBe("running");
  });
});

describe("the hold's own steps", () => {
  it("keeps through its file whether the press in the app is the yes for the update's own files (D317)", async () => {
    for (const yes of [true, false]) {
      const asked: unknown[] = [];
      const own = deps({ approveUpdate: async (u) => (asked.push(u), { outcome: "recorded" }) });
      writeFileSync(installedFile, JSON.stringify({ plugins: { "loomwright@atelier": [{ scope: "user", version: "18.0.0" }] } }));
      expect(startUpdateHold(own, yes)).toEqual({ ok: true });
      expect(readUpdateHold(store.dataDir)?.yes).toBe(yes ? true : undefined);
      await expect.poll(() => updateHoldDue(own).kind).toBe("lifted");
      expect(currentUpdateRun(store)).toMatchObject({ state: "updated" });
      expect(asked).toHaveLength(yes ? 1 : 0);
    }
  });

  it("waits while a lane runs, then installs; a refusal between the steps waits again; a lost record installs again", async () => {
    expect(startUpdateHold(deps())).toEqual({ ok: true });
    expect(startUpdateHold(deps())).toMatchObject({ ok: false, error: "hold_on" });
    runState = { ok: true, runs: [{ run_id: RUN, title: "t", status: "running", current: null, pause_reason: null, lanes: [{ lane: "L12", state: "running" }] }], lock: { held: false, pid: null } };
    expect(updateHoldDue(deps())).toMatchObject({ kind: "waiting", reason: expect.stringContaining("L12 running") });
    expect(updates).toEqual([]);
    runState = IDLE;
    // A lane starts while the marketplace updates: the plugin update does not run, and the hold waits again.
    const racing: UpdateRunner = async (file, args, options) => {
      const r = await runner(file, args, options);
      runState = { ok: true, runs: [{ run_id: RUN, title: "t", status: "running", current: null, pause_reason: null, lanes: [{ lane: "L13", state: "running" }] }], lock: { held: false, pid: null } };
      return r;
    };
    expect(updateHoldDue(deps({ runner: racing }))).toEqual({ kind: "installing" });
    await expect.poll(() => currentUpdateRun(store)?.state).toBe("refused");
    expect(updateHoldDue(deps())).toMatchObject({ kind: "waiting" });
    expect(readUpdateHold(store.dataDir)?.phase).toBe("waiting");
    runState = IDLE;
    expect(updateHoldDue(deps())).toEqual({ kind: "installing" });
    // The kernel restarts mid-install: the update's in-memory record is gone, so the hold installs again.
    resetPluginUpdateForTests(store);
    expect(updateHoldDue(deps())).toMatchObject({ kind: "waiting", reason: expect.stringContaining("kernel restarted") });
    expect(updateHoldDue(deps())).toEqual({ kind: "installing" });
    await expect.poll(() => currentUpdateRun(store)?.state).toBeOneOf(["updated", "up_to_date"]);
    expect(updateHoldDue(deps())).toEqual({ kind: "lifted", reason: "installed" });
  });

  it("never installs while the kill switch is engaged, and Cancel lifts with nothing installed", () => {
    expect(startUpdateHold(deps({ killSwitchEngaged: () => true }))).toMatchObject({ ok: false, error: "kill_switch_engaged" });
    expect(startUpdateHold(deps())).toEqual({ ok: true });
    expect(updateHoldDue(deps({ killSwitchEngaged: () => true }))).toEqual({ kind: "waiting", reason: "the kill switch is engaged" });
    expect(cancelUpdateHold(deps())).toEqual({ ok: true });
    expect(updates).toEqual([]);
    expect(readUpdateHold(store.dataDir)).toBeNull();
    expect(cancelUpdateHold(deps())).toMatchObject({ ok: false, error: "no_hold" });
  });

  it("an update the hold did not start: a direct Update is refused while held, and Cancel never lifts during a running update", async () => {
    // An update that stays running until released: the window the review found.
    let release: () => void = () => undefined;
    const gate = new Promise<void>((r) => (release = r));
    const slow: UpdateRunner = async (file, args, options) => {
      await gate;
      return runner(file, args, options);
    };
    // A manual update already running when the owner holds: the hold refuses, as before.
    const manual = startPluginUpdate(deps({ runner: slow }));
    expect(manual.ok).toBe(true);
    expect(startUpdateHold(deps())).toMatchObject({ ok: false, error: "update_running" });
    release();
    await expect.poll(() => currentUpdateRun(store)?.state).toBe("updated");

    // The hold is on (waiting); a direct Update (the page's other button, or a script) is refused, so it can't race the hold.
    expect(startUpdateHold(deps())).toEqual({ ok: true });
    expect(startPluginUpdate(deps({ runner: slow }))).toMatchObject({ ok: false, error: "hold_on" });
    expect(startPluginUpdate(deps({ runner: slow }), { by: "unattended" })).toMatchObject({ ok: false, error: "hold_on" });

    // Whatever started an update (here a record set behind the hold's back, as a kernel restart or a future caller could),
    // Cancel refuses while it runs in any phase, so no resume is queued mid-install.
    rmSync(join(store.dataDir, UPDATE_HOLD_FILE));
    let release2: () => void = () => undefined;
    const gate2 = new Promise<void>((r) => (release2 = r));
    const slow2: UpdateRunner = async (file, args, options) => {
      await gate2;
      return runner(file, args, options);
    };
    expect(startPluginUpdate(deps({ runner: slow2 })).ok).toBe(true);
    mkdirSync(join(store.dataDir, "config"), { recursive: true });
    writeFileSync(join(store.dataDir, UPDATE_HOLD_FILE), JSON.stringify({ held_at: clock.toISOString(), phase: "waiting", update_started_at: null, stopped: [] }));
    expect(readUpdateHold(store.dataDir)?.phase).toBe("waiting");
    expect(cancelUpdateHold(deps())).toMatchObject({ ok: false, error: "update_running" });
    expect(readUpdateHold(store.dataDir)).not.toBeNull();
    release2();
    await expect.poll(() => currentUpdateRun(store)?.state).toBeOneOf(["updated", "up_to_date"]);
    expect(cancelUpdateHold(deps())).toEqual({ ok: true });
  });

  it("an unreadable hold file still holds (fail toward the hold) until the owner cancels it", () => {
    mkdirSync(join(store.dataDir, "config"), { recursive: true });
    writeFileSync(join(store.dataDir, UPDATE_HOLD_FILE), "not json");
    expect(readUpdateHold(store.dataDir)?.unreadable).toBe(true);
    expect(updateHoldRefusal(store, { cwd: checkout }, clock)).toMatchObject({ reason: "update_hold" });
    expect(updateHoldDue(deps())).toMatchObject({ kind: "waiting" });
    expect(cancelUpdateHold(deps())).toEqual({ ok: true });
    expect(updateHoldRefusal(store, { cwd: checkout }, clock)).toBeUndefined();
  });

  it("the hold's routes are the owner's: the API server refuses their writes to a session", () => {
    expect(isPluginUpdateStart("POST", "/loomwright/plugin-update/hold")).toBe(true);
    expect(isPluginUpdateStart("POST", "/loomwright/plugin-update/hold/cancel")).toBe(true);
    expect(isPluginUpdateStart("POST", "/loomwright/plugin-update/hold/x")).toBe(false);
    expect(isPluginUpdateStart("POST", "/loomwright/plugin-update/hold/stop")).toBe(true);
    expect(isPluginUpdateStart("GET", "/loomwright/plugin-update")).toBe(false);
  });
});

describe("the Loomwright due work while the hold is on", () => {
  it("runs the hold's install instead of the unattended update, and serves the hold on the panel's read", async () => {
    setUnattendedUpdate(store, true, new Date(T0.getTime() - 2 * 3_600_000));
    writeMarket("18.19.0");
    const unregister = registerLoomwrightCockpit(store, {
      now: () => clock,
      sessions: fakeEventSessions({ firstId: 700 }).sessions,
      wrightSettings: () => undefined,
      baseEnv: { PATH: "/fake/bin" },
      homeDir: () => tmp,
      loomwright: { installedPluginsPath: installedFile },
      marketplacePath: marketFile,
      updateRunner: runner,
      isExecutable: (p) => p === BIN,
      readRunState: () => runState,
      killSwitchEngaged: () => false,
      lanes: { laneCommandEnv: () => ({}), stopSession: (id, options) => manager.stopSession(id, options) },
    });
    try {
      const route = (method: string, path: string) => {
        const r = loomwrightPart.routes.find((x) => x.method === method && x.path === path);
        if (r === undefined) throw new Error(`${method} ${path}`);
        return (body?: unknown) => r.handler({ store, params: {}, query: {}, body, now: () => clock } as never);
      };
      const started = await route("POST", "/loomwright/plugin-update/hold")();
      expect(started.status).toBe(200);
      expect(started.body).toMatchObject({ hold: { hold: { phase: "waiting", stopped: [] }, sessions: [] } });
      expect((await route("POST", "/loomwright/plugin-update/hold")()).status).toBe(409);
      expect((await route("POST", "/loomwright/plugin-update/hold/stop")({ session: "549" })).status).toBe(400);
      const due = loomwrightPart.dueWork?.[0];
      if (due === undefined) throw new Error("no due work");
      await due({ store, now: () => clock });
      await expect.poll(() => currentUpdateRun(store)?.state).toBe("updated");
      expect(currentUpdateRun(store)?.by).toBe("hold");
      await due({ store, now: () => clock });
      expect(readUpdateHold(store.dataDir)).toBeNull();
      const view = await route("GET", "/loomwright/plugin-update")();
      expect(view.body).toMatchObject({ hold: { hold: null, last: { reason: "installed", state: "updated", after: "18.19.0" } } });
    } finally {
      unregister();
    }
  });
});
