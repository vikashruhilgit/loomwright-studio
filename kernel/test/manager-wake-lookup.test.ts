// Item 16 (live 2026-12-10, card 121 "Lane L6 asks: SUP-CHILDREN", Manager session 439): woken in auto mode, the Manager
// looked once, with a Bash `grep`, which its charter does not grant (`allowedBashPrefixes: []`, denied
// `bash_prefix_not_allowed`), then escalated "not something I could check against a file" without trying Grep, though
// the evidence was in L6's `.supervisor/logs/*.jsonl`. The wake told it neither which tools it holds nor where a lane's
// evidence lives. It now says both, from the charter itself (never a fixed list; D22: the kernel never widens it), and
// tells it to retry with a tool it holds after a refusal, before escalating.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { requestApproval } from "../src/approvals/store.js";
import { LOOMWRIGHT_STATE_ROOT, MANAGER_ANSWER_TOOLS, parseCatalog, setQuestionSettings } from "../src/automate/question-routing.js";
import type { CatalogRead } from "../src/automate/question-routing.js";
import { resetRunFileSweep, wakeManagersOnRunEvents } from "../src/automate/run-events.js";
import { AUTOMATE_RUN_KEY } from "../src/automate/run-sessions.js";
import { notifyLaneQuestions } from "../src/loomwright/lane-view.js";
import { lanesRootOf } from "../src/loomwright/lanes.js";
import type { ScriptRun } from "../src/loomwright/lanes.js";
import { resolvedPath } from "../src/protected-paths.js";
import { questionAction, questionPayload } from "../src/sessions/owner-question.js";
import { Store } from "../src/store/index.js";
import { installRunFiles, makeCheckout } from "./fixtures/loomwright-run-files/harness.js";
import { writeManagerSettings } from "./fixtures/manager-settings.js";

const T0 = new Date("2026-12-10T10:00:00.000Z");
const T1 = new Date("2026-12-10T16:01:00.000Z");
const MANAGER = "lw-manager";
const RUN = "automate-2026-12-09-005520";
const ID = "toolu_01SUPCHILDREN";
const CATALOG: CatalogRead = { ok: true, version: "18.15.0", rows: parseCatalog("SUP-CHILDREN\thuman-only\tproceed anyway|investigate|abort\tp") };
/** The live `lw-manager` charter's tools (studio.db, 2026-12-10), plus the three answer tools auto mode needs. */
const LIVE_TOOLS = [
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
  ...MANAGER_ANSWER_TOOLS,
];

let tmp: string;
let store: Store;
let checkout: string;
let ws: number;
let coord: number;

const scripts: ScriptRun = async (_script, args) => {
  const questions = [{ lane: "L6", tool_use_id: ID, question: "FINALIZE point 5: not every spawned child settled. Proceed anyway, investigate, or abort?", asked_at: "2026-12-10T15:59:00Z", header: "SUP-CHILDREN", options: ["proceed anyway", "investigate", "abort"] }];
  if (args[0] === "lane-status") return { code: 0, stdout: `${JSON.stringify(args.includes("--inbox") ? { schema_version: 1, parent_run_id: RUN, questions } : { lanes: [] })}\n`, stderr: "" };
  return { code: 1, stdout: "", stderr: "unexpected" };
};

beforeEach(() => {
  resetRunFileSweep();
  tmp = mkdtempSync(join(tmpdir(), "studio-wake-lookup-"));
  store = new Store({ dataDir: join(tmp, "data") });
  checkout = makeCheckout(tmp, "loomwright");
  installRunFiles(checkout, "live");
  ws = Number(store.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, 'o/r', ?, ?)").run(checkout, T0.toISOString(), T0.toISOString()).lastInsertRowid);
  store.prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES (?, 'LW Manager', 'turtle', 'crew-teal', 'active', 'owner', '{}')").run(MANAGER);
  store.prepare("INSERT INTO loomwright_project_crew (workspace_id, manager, set_at) VALUES (?, ?, ?)").run(ws, MANAGER, T0.toISOString());
  coord = Number(store.prepare("INSERT INTO sessions (agent, status, cwd) VALUES (?, 'completed', ?)").run(MANAGER, checkout).lastInsertRowid);
  store
    .prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(resolvedPath(checkout), RUN, coord, MANAGER, "/loomwright:automate --backlog b --parallel 3", T0.toISOString());
  expect(setQuestionSettings(store, ws, { allowed_kinds: [], answer_cap: null, auto_mode: true }, CATALOG, T0)).toEqual({ ok: true });
});

afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

async function laneWake(): Promise<string> {
  await notifyLaneQuestions(store, { run: scripts, installOf: () => "/lw-install", now: () => T1 });
  wakeManagersOnRunEvents(store, T1, CATALOG);
  const wake = store.prepare("SELECT payload_json FROM event_queue WHERE source_ref LIKE 'lw-manager-lane:%'").pluck().get() as string | undefined;
  expect(wake).toBeDefined();
  return (JSON.parse(wake as string) as { text: string }).text;
}

describe("a Manager's wake says what it can look with, where, and to retry before escalating (item 16)", () => {
  it("names the tools the live charter grants, and says plainly there is no shell", async () => {
    writeManagerSettings(store.dataDir, MANAGER, LIVE_TOOLS);
    const text = await laneWake();
    expect(text).toContain("Your charter's tools for looking: Read, Glob, Grep.");
    expect(text).toContain("You have no shell: your charter grants no Bash command, so a Bash call (grep, cat, ls, find) is refused. Search with Grep (it takes a path and a glob, such as *.jsonl), list with Glob, read with Read.");
    expect(text).toContain("kernel_session_get");
  });

  it("names the lane's evidence by absolute path: run files, the lane's logs, state.md, the inbox, Loomwright's state", async () => {
    writeManagerSettings(store.dataDir, MANAGER, LIVE_TOOLS);
    const text = await laneWake();
    const lane = join(lanesRootOf(resolvedPath(checkout), RUN), "L6");
    expect(text).toContain(join(resolvedPath(checkout), ".supervisor", "automate", `${RUN}.md`));
    expect(text).toContain(join(lane, ".supervisor", "automate", `${RUN}-L6.md`));
    expect(text).toContain(join(lane, ".supervisor", "logs", "*.jsonl"));
    expect(text).toContain(join(lane, ".supervisor", "state.md"));
    expect(text).toContain(join(lane, ".supervisor", "inbox", "questions", `${ID}.json`));
    expect(text).toContain(join(store.dataDir, LOOMWRIGHT_STATE_ROOT));
  });

  it("tells it to retry with a tool it holds after a refusal, before it escalates", async () => {
    writeManagerSettings(store.dataDir, MANAGER, LIVE_TOOLS);
    const text = await laneWake();
    expect(text).toContain("If the kernel refuses a tool call, that is not a dead end: retry the same lookup with a tool listed above before you escalate. Escalate as cannot_answer only after the tools you hold found nothing to quote.");
  });

  it("is derived from the charter, not a fixed list: shell prefixes are named, and an ungranted Grep is not offered", async () => {
    const file = writeManagerSettings(store.dataDir, MANAGER, ["Read", ...MANAGER_ANSWER_TOOLS]);
    const { readFileSync, writeFileSync } = await import("node:fs");
    const s = JSON.parse(readFileSync(file, "utf8")) as { tool_policy: { allowedBashPrefixes: string[] } };
    s.tool_policy.allowedBashPrefixes = ["git log", "git show"];
    writeFileSync(file, JSON.stringify(s));
    const text = await laneWake();
    expect(text).toContain("Your charter's tools for looking: Read.");
    expect(text).toContain("Bash only for commands that start with: git log, git show (no pipes, ;, $ or redirects).");
    expect(text).not.toContain("You have no shell");
    expect(text).not.toContain("Search with Grep");
  });

  it("a run session's question card wake carries the same tools line and the retry rule", async () => {
    writeManagerSettings(store.dataDir, MANAGER, LIVE_TOOLS);
    const run = Number(store.prepare("INSERT INTO sessions (agent, status, cwd) VALUES (?, 'running', ?)").run(MANAGER, checkout).lastInsertRowid);
    const payload = { agent: MANAGER, [AUTOMATE_RUN_KEY]: { kind: "backlog", checkout, repo: "o/r", workspace_id: ws, backlog: ".supervisor/requirements/x/_BACKLOG.md" } };
    const q = Number(store.prepare("INSERT INTO event_queue (kind, payload_json, status) VALUES ('message', ?, 'done')").run(JSON.stringify(payload)).lastInsertRowid);
    store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: run }));
    const questions = [{ question: "Waive?", header: "AUT-WAIVE", multiSelect: false, options: [{ label: "Waive", description: "" }, { label: "Run it", description: "" }] }];
    const id = requestApproval(store, { agent: MANAGER, sessionId: run, action: questionAction(questions), payload: questionPayload(questions), source: "rail" }, T1).id;
    wakeManagersOnRunEvents(store, T1, CATALOG);
    const text = (JSON.parse(store.prepare("SELECT payload_json FROM event_queue WHERE source_ref = ?").pluck().get(`lw-manager-question:${id}`) as string) as { text: string }).text;
    expect(text).toContain("Your charter's tools for looking: Read, Glob, Grep.");
    expect(text).toContain("You have no shell");
    expect(text).toContain(join(resolvedPath(checkout), ".supervisor", "automate"));
    expect(text).toContain("retry the same lookup with a tool listed above before you escalate");
  });
});
