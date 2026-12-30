// Bug 5 (run automate-2026-12-09-005520, 2026-12-10 12:45–12:52Z): the kernel woke the project's Manager six times for
// lanes the wave close-out had already finished. Sessions 433–438 read "L1 parked (awaiting_merge)", "L1 parked
// (awaiting_go)", "L3 parked (awaiting_go)" and "L1/L2/L3 finished", each with an owner notification ("Only you can
// resume it"), though fleet-closeout had already merged, closed out and removed the three lanes. Two causes, each pinned:
// - a converted lane's own run file (`<parent>-L<n>.md`, `lane_of`) was read as a run of its own, so each state
//   fleet-closeout walked it through (awaiting_merge → awaiting_go → done) was a park or a finish to wake for;
// - a wake queued at one state started its session minutes later (admission parked it behind the coordinator), and
//   nothing re-read the run before starting it, so the Manager read a state that no longer held.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAgent } from "../src/agents/charter-files.js";
import { allowedToolsForJobs, buildToolCatalogue } from "../src/features/catalogue.js";
import { QUESTION_TOOLS, parseCatalog, setQuestionSettings } from "../src/automate/question-routing.js";
import type { CatalogRead } from "../src/automate/question-routing.js";
import { resetRunFileSweep, staleManagerRunWake, wakeManagersOnRunEvents } from "../src/automate/run-events.js";
import { brainMessageHandler, getBrainMessageByQueueId } from "../src/brain/index.js";
import type { LoomwrightSummary } from "../src/brain/index.js";
import { enqueueEvent, getQueueRow, toQueuedEvent } from "../src/loop/queue.js";
import { runStep, runStepAsync } from "../src/loop/steps.js";
import type { EventContext } from "../src/loop/types.js";
import { lanesRootOf } from "../src/loomwright/lanes.js";
import { SessionManager } from "../src/sessions/index.js";
import { Store } from "../src/store/index.js";
import { removeSavedWorkspace } from "../src/console/workspaces.js";
import { decideApproval, requestApproval } from "../src/approvals/store.js";
import { AUTOMATE_RUN_KEY } from "../src/automate/run-sessions.js";
import { questionAction, questionPayload } from "../src/sessions/owner-question.js";
import { fakeSessions, makePluginDir, stubProvider } from "./session-fakes.js";

const T0 = new Date("2026-12-10T12:00:00.000Z");
const RUN = "automate-2026-12-09-005520";
const MANAGER = "lwm";
const CATALOG: CatalogRead = { ok: true, version: "18.13.1", rows: parseCatalog("AUT-SUMMARY\tallowed\tKeep summary|Drop summary\tp") };
const UNAVAILABLE: LoomwrightSummary = { ok: false, reason: "not_installed (test)" };

let tmp: string;
let store: Store;
let manager: SessionManager;
let fakes: ReturnType<typeof fakeSessions>;
let checkout: string;
let ws: number;

const dir = (): string => join(checkout, ".supervisor", "automate");

beforeEach(() => {
  resetRunFileSweep();
  tmp = mkdtempSync(join(tmpdir(), "studio-stale-wake-"));
  store = new Store({ dataDir: join(tmp, "data") });
  const home = join(tmp, "home");
  mkdirSync(home);
  fakes = fakeSessions();
  manager = new SessionManager(
    { store, authProvider: stubProvider(), loomwrightPath: makePluginDir(tmp), stopGraceMs: 10, baseEnv: { PATH: "/usr/bin" } },
    { ...fakes.deps, homeDir: home, now: () => T0 },
  );
  checkout = join(tmp, "work", "loomwright");
  mkdirSync(dir(), { recursive: true });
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
    workspaces: [],
  };
  expect(createAgent(store, store.dataDir, charter, { by: "owner" }, T0).ok).toBe(true);
  store.prepare("INSERT INTO loomwright_project_crew (workspace_id, manager, set_at) VALUES (?, ?, ?)").run(ws, MANAGER, T0.toISOString());
  expect(setQuestionSettings(store, ws, { allowed_kinds: [] }, CATALOG, new Date("2026-12-09T00:00:00.000Z"))).toEqual({ ok: true });
});

afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

/** The parent run file, `running`, with a `.lanes` table naming L1–L3 (as `lane-launch` writes it). */
function parent(status = "running"): void {
  writeFileSync(join(dir(), `${RUN}.md`), `# Automate Run: ${RUN} — all open backlog items (parallel 3)\n## Status: ${status}\n## Run Config\n- parallel: 3\n## Current\n- item: null | status: null | pr: null | branch: null\n- pause_reason: null\n`);
  const head = "#lane\tpath\titem\trun_id\tpid\tpid_start\tsession_id\tstate\tlast_launch_utc\tblocked_reason\n";
  const rows = ["L1", "L2", "L3"].map((l) => `${l}\t${join(lanesRootOf(checkout, RUN), l)}\t.supervisor/requirements/${l}.md\t${RUN}-${l}\t1\tx\ts-${l}\tlaunched\t2026-12-10T10:00:00Z\t-\n`).join("");
  writeFileSync(join(dir(), `${RUN}.lanes`), head + rows);
}

/** A converted lane's own run file beside its parent, as fleet-closeout walks it: `awaiting_merge`, `awaiting_go`, `done`. */
function laneRun(lane: string, state: "awaiting_merge" | "awaiting_go" | "done"): void {
  const status = state === "done" ? "done" : "paused";
  writeFileSync(
    join(dir(), `${RUN}-${lane}.md`),
    `# Automate Run: ${RUN}-${lane} — .supervisor/requirements/${lane}.md\n## Status: ${status}\n## Run Config\n- mode: safe | limit: 1\n## Queue\n- [${state === "done" ? "x" : " "}] .supervisor/requirements/${lane}.md\n## Current\n- item: .supervisor/requirements/${lane}.md | status: ${state} | pr: https://github.com/o/r/pull/1130 | branch: feature/x\n- pause_reason: ${state === "done" ? "null" : state}\n`,
  );
}

/** A run of its own (no parent names it), paused with `reason`, created after the settings (its first Progress line). */
function ownRun(id: string, reason: string, status = "paused"): void {
  writeFileSync(
    join(dir(), `${id}.md`),
    `# Automate Run: ${id} — one item\n## Status: ${status}\n## Run Config\n- mode: safe | limit: 1\n## Current\n- item: .supervisor/requirements/a.md | status: ${reason} | pr: null | branch: null\n- pause_reason: ${reason}\n## Progress\n- 2026-12-10T11:00:00Z run created\n`,
  );
}

const managerWakes = (): string[] =>
  store.prepare<[string], string>("SELECT source_ref FROM event_queue WHERE json_extract(payload_json, '$.agent') = ? AND source_ref LIKE 'lw-manager-run:%' ORDER BY id").pluck().all(MANAGER);

function eventCtx(id: number): EventContext {
  const row = getQueueRow(store, id);
  return {
    event: toQueuedEvent(row as NonNullable<typeof row>, "message"),
    store,
    runStep: (name, fn, opts) => runStep(store, `event:${id}:${name}`, fn, opts),
    runStepAsync: (name, fn, opts) => runStepAsync(store, `event:${id}:${name}`, fn, opts),
    sessions: manager,
  };
}

const handle = async (id: number): Promise<void> => {
  await brainMessageHandler({ now: () => T0, timeZone: () => "UTC", loomwright: () => UNAVAILABLE })(eventCtx(id));
};

describe("a converted lane's run file never wakes the Manager (the coordinator drives it)", () => {
  it("each close-out state of a lane's own run file (awaiting_merge, awaiting_go, done) wakes nobody", () => {
    parent();
    for (const state of ["awaiting_merge", "awaiting_go", "done"] as const) {
      for (const lane of ["L1", "L2", "L3"]) laneRun(lane, state);
      resetRunFileSweep();
      wakeManagersOnRunEvents(store, new Date(), CATALOG);
    }
    expect(managerWakes()).toEqual([]);
  });

  it("a run of its own still wakes on a park and on a finish", () => {
    ownRun("2026-12-10-120000-solo", "awaiting_merge");
    wakeManagersOnRunEvents(store, new Date(), CATALOG);
    ownRun("2026-12-10-120000-solo", "done", "done");
    resetRunFileSweep();
    wakeManagersOnRunEvents(store, new Date(), CATALOG);
    expect(managerWakes()).toEqual([`lw-manager-run:${ws}:2026-12-10-120000-solo:paused:awaiting_merge`, `lw-manager-run:${ws}:2026-12-10-120000-solo:done`]);
  });
});

it("a park because another run has every item is said in words, not as a failure (D298)", () => {
  ownRun("2026-12-10-120000-solo", "claimed_elsewhere");
  wakeManagersOnRunEvents(store, new Date(), CATALOG);
  const ref = `lw-manager-run:${ws}:2026-12-10-120000-solo:paused:claimed_elsewhere`;
  const text = store.prepare<[string], string>("SELECT json_extract(payload_json, '$.text') FROM event_queue WHERE source_ref = ?").pluck().get(ref) ?? "";
  expect(text).toContain("parked (every item left is being built in another run)");
  expect(text).toContain("did not fail and is not stalled");
  expect(text).not.toContain("claimed_elsewhere");
});

describe("a run wake whose state no longer holds starts no session", () => {
  const ID = "2026-12-10-120000-solo";

  it("reads the run again: current, moved on, gone, or a lane's file", () => {
    ownRun(ID, "awaiting_merge");
    expect(staleManagerRunWake(store, `lw-manager-run:${ws}:${ID}:paused:awaiting_merge`)).toBeUndefined();
    expect(staleManagerRunWake(store, `lw-manager-run:${ws}:${ID}:paused:awaiting_go`)).toMatch(/^stale_wake: /);
    expect(staleManagerRunWake(store, `lw-manager-run:${ws}:${ID}:done`)).toMatch(/^stale_wake: /);
    expect(staleManagerRunWake(store, `lw-manager-run:${ws}:2026-12-10-gone:done`)).toMatch(/^stale_wake: /);
    parent();
    laneRun("L1", "awaiting_merge");
    expect(staleManagerRunWake(store, `lw-manager-run:${ws}:${RUN}-L1:paused:awaiting_merge`)).toMatch(/^stale_wake: .*lane/);
    // Other wakes are not run-state wakes: never stale by this check.
    expect(staleManagerRunWake(store, "lw-manager-stop:431")).toBeUndefined();
    expect(staleManagerRunWake(store, null)).toBeUndefined();
  });

  it("the live sequence: queued at awaiting_merge, started after the run moved on: no session, the row says why", async () => {
    ownRun(ID, "awaiting_merge");
    wakeManagersOnRunEvents(store, new Date(), CATALOG);
    const id = store.prepare<[string], number>("SELECT id FROM event_queue WHERE source_ref = ?").pluck().get(`lw-manager-run:${ws}:${ID}:paused:awaiting_merge`) as number;
    expect(id).toBeGreaterThan(0);
    // Close-out moved the run on before the parked wake was delivered.
    ownRun(ID, "done", "done");
    await handle(id);
    expect(fakes.calls).toHaveLength(0);
    const row = getBrainMessageByQueueId(store, id);
    expect(row?.status).toBe("failed");
    expect(row?.detail).toMatch(/^stale_wake: /);
  });

  it("a wake still current starts its session as before", async () => {
    ownRun(ID, "awaiting_merge");
    wakeManagersOnRunEvents(store, new Date(), CATALOG);
    const id = store.prepare<[string], number>("SELECT id FROM event_queue WHERE source_ref = ?").pluck().get(`lw-manager-run:${ws}:${ID}:paused:awaiting_merge`) as number;
    await handle(id);
    expect(fakes.calls).toHaveLength(1);
    expect(getBrainMessageByQueueId(store, id)?.session_id).not.toBeNull();
  });

  it("a message with no source_ref (a chat message) is never checked", async () => {
    const { id } = enqueueEvent(store, { kind: "message", payload: { text: "hello", agent: MANAGER } }, T0);
    await handle(id);
    expect(fakes.calls).toHaveLength(1);
  });
});

// ---- D313: the project was removed meanwhile ----

const T1 = new Date("2026-12-10T12:05:00.000Z");
function second(): number {
  const other = join(tmp, "work", "other");
  mkdirSync(other, { recursive: true });
  return Number(store.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, 'o/other', ?, ?)").run(other, T0.toISOString(), T0.toISOString()).lastInsertRowid);
}
function runSession(status: string): number {
  const id = Number(store.prepare("INSERT INTO sessions (agent, status, cwd) VALUES (?, ?, ?)").run(MANAGER, status, checkout).lastInsertRowid);
  const payload = { agent: MANAGER, [AUTOMATE_RUN_KEY]: { kind: "backlog", checkout, repo: "o/r", workspace_id: ws, backlog: join(checkout, ".supervisor", "requirements", "x", "_BACKLOG.md") } };
  const q = Number(store.prepare("INSERT INTO event_queue (kind, payload_json, status) VALUES ('message', ?, 'done')").run(JSON.stringify(payload)).lastInsertRowid);
  store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: id }));
  return id;
}
const Q = [{ question: "Keep it?", header: "AUT-SUMMARY", multiSelect: false, options: ["Keep summary", "Drop summary"].map((label) => ({ label, description: "" })) }];
const wakes = (): { id: number; source_ref: string; status: string }[] => store.prepare<[], { id: number; source_ref: string; status: string }>("SELECT id, source_ref, status FROM event_queue WHERE source_ref LIKE 'lw-manager-question:%' ORDER BY id").all();

describe("a Manager wake for a removed project's card", () => {
  it("starts no session once the project is removed (the Manager has another project)", async () => {
    expect(setQuestionSettings(store, ws, { allowed_kinds: ["AUT-SUMMARY"] }, CATALOG, T0)).toEqual({ ok: true });
    ownRun("2026-12-10-120000-solo", "x", "running");
    const other = second();
    store.prepare("INSERT INTO loomwright_project_crew (workspace_id, manager, set_at) VALUES (?, ?, ?)").run(other, MANAGER, T0.toISOString());
    requestApproval(store, { agent: MANAGER, sessionId: runSession("running"), action: questionAction(Q), payload: questionPayload(Q), source: "rail" }, T0);
    wakeManagersOnRunEvents(store, T0, CATALOG);
    expect(wakes()).toHaveLength(1);
    removeSavedWorkspace(store, ws, T1);
    await handle(wakes()[0]!.id);
    expect(fakes.calls).toHaveLength(0);
  });
});

describe("a card of a removed project's run, approved while it is removed", () => {
  it("is said not to have run", async () => {
    ownRun("2026-12-10-120000-solo", "x", "running");
    const run = runSession("completed");
    const card = requestApproval(store, { agent: MANAGER, sessionId: run, action: "git push", payload: { tool: "Bash", command: "git push -u origin x", cwd: checkout }, source: "rail" }, T0).id;
    removeSavedWorkspace(store, ws, T1);
    decideApproval(store, { id: card, decision: "once", by: "owner", client: "app" }, T1);
    const q = store.prepare<[], { id: number; payload_json: string }>("SELECT id, payload_json FROM event_queue WHERE status = 'pending' ORDER BY id DESC LIMIT 1").get();
    await handle(q!.id);
    expect(fakes.calls).toHaveLength(0);
    expect(store.prepare("SELECT title FROM notifications ORDER BY id DESC LIMIT 1").pluck().get()).toBe("Your decision changed nothing: its project was removed");
  });
});
