// The project Manager's three answer tools through the REAL permission check, not just their handlers (event 99438).
//
// Live, 2026-12-09T03:13:09Z: session 369 (the owner's LW Manager) called `kernel_run_question_escalate` and the
// session gate denied it `tool_not_allowed`. The Manager had been approved on 2026-12-06, before lq3 added the three
// tools, and a crew member's tools come only from its approved charter, so its settings never listed them; the wake
// still asked it to answer or escalate. These tests pin both halves:
// - a charter drafted for the job "Answer run questions" lets a Manager session call each tool through the session
//   manager's PreToolUse gate, reached through the brain handler from a wake message (the path a wake takes);
// - a charter without them is denied at that gate, the kernel reports the gap, never wakes that Manager, and asks
//   Wright once to draft the charter change.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HookCallback, HookInput } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAgent } from "../src/agents/charter-files.js";
import { agentSettingsPath } from "../src/agents/settings.js";
import { MANAGER_ANSWER_TOOLS, QUESTION_TOOLS, managerGrantMissing, parseCatalog, setQuestionSettings, settingsView } from "../src/automate/question-routing.js";
import type { CatalogRead } from "../src/automate/question-routing.js";
import { MANAGER_GRANT_REF, resetRunFileSweep, wakeManagersOnRunEvents } from "../src/automate/run-events.js";
import { brainMessageHandler, getBrainMessageByQueueId } from "../src/brain/index.js";
import type { LoomwrightSummary } from "../src/brain/index.js";
import { allowedToolsForJobs, buildToolCatalogue } from "../src/features/catalogue.js";
import { requestApproval } from "../src/approvals/store.js";
import { AUTOMATE_RUN_KEY } from "../src/automate/run-sessions.js";
import { enqueueEvent, getQueueRow, toQueuedEvent } from "../src/loop/queue.js";
import { questionAction, questionPayload } from "../src/sessions/owner-question.js";
import { runStep, runStepAsync } from "../src/loop/steps.js";
import type { EventContext } from "../src/loop/types.js";
import { MANAGER_CHARTER_RULES } from "../src/loomwright/project-crew.js";
import { SessionManager } from "../src/sessions/index.js";
import { Store } from "../src/store/index.js";
import { fakeSessions, makePluginDir, stubProvider } from "./session-fakes.js";

const T0 = new Date("2026-12-09T03:00:00.000Z");
const MANAGER = "lwm";
const CATALOG: CatalogRead = { ok: true, version: "18.11.4", rows: parseCatalog("AUT-SUMMARY\tallowed\tKeep summary|Drop summary\tp") };
/** The live Manager's list on 2026-12-09 (`config/agents/lw-manager.json`): lq2's charter, before lq3's tools. */
const LIVE_STALE_LIST = [
  "Read",
  "Glob",
  "Grep",
  "mcp__kernel__kernel_session_list",
  "mcp__kernel__kernel_session_get",
  "mcp__kernel__kernel_event_list",
  "mcp__kernel__kernel_approval_list",
  "mcp__kernel__kernel_budget_usage",
  "mcp__kernel__kernel_settings_get",
  "mcp__kernel__kernel_notify",
];
/** A minimal valid input per tool; the gate decides on the name and never runs the handler. */
const INPUTS: Readonly<Record<string, unknown>> = {
  mcp__kernel__kernel_run_question_answer: { approval_id: 1, answer: "Keep summary", citations: [{ file: "/x", quote: "the owner wants every finding" }] },
  mcp__kernel__kernel_run_question_escalate: { lane: { parent_run_id: "automate-2026-12-09-005520", lane: "L2", tool_use_id: "toolu_01" }, reason: "not in the brief" },
  mcp__kernel__kernel_run_next_suggest: { queue_id: 7, reason: "smallest first" },
};
const UNAVAILABLE: LoomwrightSummary = { ok: false, reason: "not_installed (test)" };

type Decision = { hookEventName: string; permissionDecision: string; permissionDecisionReason: string };

let tmp: string;
let store: Store;
let manager: SessionManager;
let fakes: ReturnType<typeof fakeSessions>;
let ws: number;

beforeEach(() => {
  resetRunFileSweep();
  tmp = mkdtempSync(join(tmpdir(), "studio-grant-"));
  store = new Store({ dataDir: join(tmp, "data") });
  const home = join(tmp, "home");
  mkdirSync(home);
  fakes = fakeSessions();
  manager = new SessionManager(
    { store, authProvider: stubProvider(), loomwrightPath: makePluginDir(tmp), stopGraceMs: 10, baseEnv: { PATH: "/usr/bin" } },
    { ...fakes.deps, homeDir: home, now: () => T0 },
  );
  const checkout = join(tmp, "work", "loomwright");
  mkdirSync(checkout, { recursive: true });
  ws = Number(store.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, 'o/r', ?, ?)").run(checkout, T0.toISOString(), T0.toISOString()).lastInsertRowid);
});

afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

/** The owner-approved charter of a Manager granting `allowedTools`, created as an approval creates it. */
function managerCharter(allowedTools: readonly string[]): void {
  const charter = {
    id: MANAGER,
    display_name: "LW Manager",
    avatar: { shape: "turtle", hue: "crew-teal" },
    persona: "The Manager for a Loomwright project.",
    duties: ["Keep track of the project's runs."],
    boundaries: ["Never merges."],
    model: "claude-sonnet-5-5",
    permission_mode: "default",
    tool_policy: { allowedTools, allowedBashPrefixes: [], never: ["gh_api_write"] },
    limits: { sessions_at_once: 1 },
    workspaces: [],
  };
  const made = createAgent(store, store.dataDir, charter, { by: "owner" }, T0);
  expect(made.ok, JSON.stringify(made)).toBe(true);
  store.prepare("INSERT INTO loomwright_project_crew (workspace_id, manager, set_at) VALUES (?, ?, ?)").run(ws, MANAGER, T0.toISOString());
}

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

/** A wake message to the Manager run through the brain handler; the started session's PreToolUse gate. */
async function wokenManagerGate(): Promise<(tool: string) => Promise<Decision>> {
  const { id } = enqueueEvent(store, { kind: "message", payload: { text: "A run question is waiting.", agent: MANAGER } }, T0);
  await brainMessageHandler({ now: () => T0, timeZone: () => "UTC", loomwright: () => UNAVAILABLE })(eventCtx(id));
  expect(getBrainMessageByQueueId(store, id)?.session_id).not.toBeNull();
  const hook = fakes.calls[fakes.calls.length - 1]?.options.hooks?.PreToolUse?.[0]?.hooks[0] as HookCallback;
  return async (tool) => {
    const input = { hook_event_name: "PreToolUse", tool_name: tool, tool_input: INPUTS[tool] ?? {}, tool_use_id: "toolu_1", session_id: "s", transcript_path: "/dev/null", cwd: tmp } as unknown as HookInput;
    return ((await hook(input, "toolu_1", { signal: new AbortController().signal })) as { hookSpecificOutput: Decision }).hookSpecificOutput;
  };
}

function decisions(): { tool: string; decision: string; reason: string }[] {
  return store
    .prepare<[], string>("SELECT payload_json FROM events WHERE kind = 'tool_decision' ORDER BY id")
    .pluck()
    .all()
    .map((p) => JSON.parse(p) as { tool: string; decision: string; reason: string });
}

describe("the Manager's answer tools and the job that grants them", () => {
  it("are exactly the job 'Answer run questions', as a charter drafted for it lists them and the offer names them", () => {
    const drafted = allowedToolsForJobs(buildToolCatalogue(QUESTION_TOOLS), ["answer_run_questions"]);
    expect([...drafted].sort()).toEqual([...MANAGER_ANSWER_TOOLS].sort());
    expect(MANAGER_ANSWER_TOOLS).toEqual(["mcp__kernel__kernel_run_question_answer", "mcp__kernel__kernel_run_question_escalate", "mcp__kernel__kernel_run_next_suggest"]);
    for (const tool of MANAGER_ANSWER_TOOLS) expect(MANAGER_CHARTER_RULES).toContain(tool.slice("mcp__kernel__".length));
  });
});

describe("a woken Manager session through the real permission check", () => {
  it("a charter with the job: answer, escalate and suggest are each allowed at the session gate", async () => {
    managerCharter(["Read", ...allowedToolsForJobs(buildToolCatalogue(QUESTION_TOOLS), ["answer_run_questions"])]);
    expect(managerGrantMissing(store, MANAGER)).toEqual([]);
    const gate = await wokenManagerGate();
    for (const tool of MANAGER_ANSWER_TOOLS) expect((await gate(tool)).permissionDecision, tool).toBe("allow");
    expect(decisions().filter((d) => d.decision !== "allow")).toEqual([]);
  });

  it("the live stale charter (event 99438): each is denied tool_not_allowed, and the kernel names all three missing", async () => {
    managerCharter(LIVE_STALE_LIST);
    const gate = await wokenManagerGate();
    for (const tool of MANAGER_ANSWER_TOOLS) expect((await gate(tool)).permissionDecision, tool).toBe("deny");
    expect(decisions().map((d) => [d.tool, d.reason])).toEqual(MANAGER_ANSWER_TOOLS.map((t) => [t, "tool_not_allowed"]));
    expect(managerGrantMissing(store, MANAGER)).toEqual(MANAGER_ANSWER_TOOLS);
  });
});

describe("the kernel never wakes a Manager its charter keeps from acting", () => {
  /** A page run session of the Manager in the project, holding one AUT-SUMMARY question card asked after the settings. */
  function pendingCard(): void {
    const checkout = join(tmp, "work", "loomwright");
    const run = Number(store.prepare("INSERT INTO sessions (agent, status, cwd) VALUES (?, 'running', ?)").run(MANAGER, checkout).lastInsertRowid);
    const payload = { agent: MANAGER, [AUTOMATE_RUN_KEY]: { kind: "backlog", checkout, repo: "o/r", workspace_id: ws, backlog: ".supervisor/requirements/x/_BACKLOG.md" } };
    const q = Number(store.prepare("INSERT INTO event_queue (kind, payload_json, status) VALUES ('message', ?, 'done')").run(JSON.stringify(payload)).lastInsertRowid);
    store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: run }));
    const questions = [{ question: "Keep it?", header: "AUT-SUMMARY", multiSelect: false, options: [{ label: "Keep summary", description: "" }, { label: "Drop summary", description: "" }] }];
    requestApproval(store, { agent: MANAGER, sessionId: run, action: questionAction(questions), payload: questionPayload(questions), source: "rail" }, new Date(T0.getTime() + 60_000));
  }
  const queued = (agent: string): string[] =>
    store.prepare<[string], string>("SELECT source_ref FROM event_queue WHERE json_extract(payload_json, '$.agent') = ? AND source_ref IS NOT NULL ORDER BY id").pluck().all(agent);

  it("a stale charter: no wake; Wright is asked once to draft the grant; the owner's settings read the gap", () => {
    managerCharter(LIVE_STALE_LIST);
    expect(setQuestionSettings(store, ws, { allowed_kinds: ["AUT-SUMMARY"], answer_cap: null }, CATALOG, T0)).toEqual({ ok: true });
    pendingCard();
    const later = new Date(T0.getTime() + 120_000);
    wakeManagersOnRunEvents(store, later, CATALOG);
    wakeManagersOnRunEvents(store, later, CATALOG);
    expect(queued(MANAGER)).toEqual([]);
    expect(queued("wright")).toEqual([`${MANAGER_GRANT_REF}:${MANAGER}:${MANAGER_ANSWER_TOOLS.join(",")}`]);
    const ask = JSON.parse(store.prepare<[], string>("SELECT payload_json FROM event_queue WHERE json_extract(payload_json, '$.agent') = 'wright'").pluck().get() as string) as { text: string };
    expect(ask.text).toContain("kernel_agent_update");
    expect(ask.text).toContain("Answer run questions");
    expect(settingsView(store, ws, CATALOG).manager_grant_missing).toEqual(MANAGER_ANSWER_TOOLS);
  });

  it("with nothing allowed, a stale charter asks Wright for nothing", () => {
    managerCharter(LIVE_STALE_LIST);
    expect(setQuestionSettings(store, ws, { allowed_kinds: [], answer_cap: null }, CATALOG, T0)).toEqual({ ok: true });
    wakeManagersOnRunEvents(store, new Date(T0.getTime() + 120_000), CATALOG);
    expect(queued("wright")).toEqual([]);
  });

  it("once the owner approves the charter change, the same card wakes the Manager", () => {
    managerCharter(LIVE_STALE_LIST);
    expect(setQuestionSettings(store, ws, { allowed_kinds: ["AUT-SUMMARY"], answer_cap: null }, CATALOG, T0)).toEqual({ ok: true });
    pendingCard();
    wakeManagersOnRunEvents(store, new Date(T0.getTime() + 120_000), CATALOG);
    expect(queued(MANAGER)).toEqual([]);
    // The owner's approval rewrites the crew member's settings from the approved charter; stand in for that write here.
    const file = agentSettingsPath(store.dataDir, MANAGER);
    const json = JSON.parse(readFileSync(file, "utf8")) as { tool_policy: { allowedTools: string[] } };
    json.tool_policy.allowedTools.push(...MANAGER_ANSWER_TOOLS);
    writeFileSync(file, `${JSON.stringify(json, null, 2)}\n`);
    expect(settingsView(store, ws, CATALOG).manager_grant_missing).toEqual([]);
    wakeManagersOnRunEvents(store, new Date(T0.getTime() + 180_000), CATALOG);
    expect(queued(MANAGER)).toHaveLength(1);
  });
});
