// D178: an AUT-OVERLAP question's Manager wake carries what the kernel read about the other lane (its state and PR)
// and every earlier Defer of the same item in the run, as facts; the kernel picks no answer.
//
// The live case is pinned in `fixtures/overlap-defer-loop/live-case.json` (run automate-2026-12-17-202218, read-only
// studio.db and run files, 2026-12-23): L18, L19, L20 and L21 of one item each asked AUT-OVERLAP against L15
// (`escalated`, PR #1284 open), and the Manager answered "Defer to next wave" four times, each lane removed and the
// item started again. Never a real Loomwright, lane process or model: the lane script is a fake.
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { requestApproval } from "../src/approvals/store.js";
import { OVERLAP_HEADER, overlapFactLines, overlapFacts, overlapItemOf, overlapLaneOf, overlapPeersOf, priorDefersOf } from "../src/automate/overlap-facts.js";
import { answerLaneQuestion, parseCatalog, setQuestionSettings } from "../src/automate/question-routing.js";
import type { CatalogRead } from "../src/automate/question-routing.js";
import { resetRunFileSweep, wakeManagersOnRunEvents } from "../src/automate/run-events.js";
import { AUTOMATE_RUN_KEY } from "../src/automate/run-sessions.js";
import { notifyLaneQuestions } from "../src/loomwright/lane-view.js";
import { lanesRootOf } from "../src/loomwright/lanes.js";
import type { ScriptRun } from "../src/loomwright/lanes.js";
import { resolvedPath } from "../src/protected-paths.js";
import { questionAction, questionPayload } from "../src/sessions/owner-question.js";
import { Store } from "../src/store/index.js";
import { makeCheckout } from "./fixtures/loomwright-run-files/harness.js";
import { writeManagerSettings } from "./fixtures/manager-settings.js";

interface LiveQuestion {
  readonly approval: number;
  readonly requested_at: string;
  readonly header: string;
  readonly question: string;
  readonly options: readonly string[];
}
interface LiveDefer {
  readonly event: number;
  readonly at: string;
  readonly payload: Record<string, unknown> & { readonly lane: string; readonly line: string };
}
interface LiveCase {
  readonly run: string;
  readonly item: string;
  readonly questions: readonly LiveQuestion[];
  readonly defers: readonly LiveDefer[];
  readonly manager_reasons: readonly { readonly lane: string | null; readonly answer: string; readonly note: string | null; readonly reason: string | null }[];
  readonly l15_run_file_head: string;
}
const LIVE = JSON.parse(readFileSync(new URL("./fixtures/overlap-defer-loop/live-case.json", import.meta.url), "utf8")) as LiveCase;
const RUN = LIVE.run;
const ITEM = LIVE.item;
const [Q18, Q19, Q20] = LIVE.questions as [LiveQuestion, LiveQuestion, LiveQuestion];
const PR_1284 = "https://github.com/vikashruhilgit/loomwright/pull/1284";

const T0 = new Date("2026-12-22T00:00:00.000Z");
const T1 = new Date("2026-12-23T00:07:20.000Z");
const MANAGER = "lwm";

const CATALOG: CatalogRead = {
  ok: true,
  version: "18.40.0",
  rows: parseCatalog(["AUT-OVERLAP\tauto\tSerialize|Continue in parallel|Defer to next wave|Revise\tp", "LP-SAVE\tauto\tSave and exit|Refine further\tp"].join("\n")),
};

let tmp: string;
let store: Store;
let checkout: string;
let ws: number;
let coord: number;
let inbox: unknown[];
let lwInstall: string;

const laneDir = (lane: string): string => join(lanesRootOf(resolvedPath(checkout), RUN), lane);
const automateDir = (): string => join(checkout, ".supervisor", "automate");

const run: ScriptRun = async (_script, args) => {
  if (args[0] === "lane-status") return { code: 0, stdout: `${JSON.stringify(args.includes("--inbox") ? { schema_version: 1, parent_run_id: RUN, questions: inbox } : { lanes: [] })}\n`, stderr: "" };
  if (args[0] === "lane-answer") return { code: 0, stdout: "lane-answer: L20 AUT-OVERLAP — Serialize ⇒ lane-scope-decide serialize\nlane-scope-decide: L20 waits for L15 (serialize)\n", stderr: "" };
  return { code: 1, stdout: "", stderr: "unexpected" };
};
const installOf = (id: number): string | undefined => (id === coord ? lwInstall : undefined);

function session(agentId: string, status: string): number {
  return Number(store.prepare("INSERT INTO sessions (agent, status, cwd) VALUES (?, ?, ?)").run(agentId, status, checkout).lastInsertRowid);
}

/** The parent run file (running), its `.lanes` table and L15's own run file as the live run had them at 00:07Z. */
function writeRun(lanes: readonly (readonly [string, string, string])[] = [["L15", "generic-claim-budget/2026-12-04-082908-the-usage-budget-answers-from-an-owner-set-command.md", "launched"], ["L20", ITEM.replace(".supervisor/requirements/", ""), "launched"]]): void {
  mkdirSync(automateDir(), { recursive: true });
  writeFileSync(join(automateDir(), `${RUN}.md`), `# Automate Run: ${RUN} — all open items (parallel 5)\n## Status: running\n## Run Config\n- mode: safe | limit: 43\n- parallel: 5\n## Current\n- item: null | status: null | pr: null | branch: null\n- pause_reason: null\n`);
  const head = "#lane\tpath\titem\trun_id\tpid\tpid_start\tsession_id\tstate\tlast_launch_utc\tblocked_reason\n";
  const body = lanes.map(([lane, item, state]) => `${lane}\t${laneDir(lane)}\t.supervisor/requirements/${item}\t${RUN}-${lane}\t-\t-\ts-${lane}\t${state}\t2026-12-22T18:25:06Z\t-\n`).join("");
  writeFileSync(join(automateDir(), `${RUN}.lanes`), head + body);
  mkdirSync(join(laneDir("L15"), ".supervisor", "automate"), { recursive: true });
  writeFileSync(join(laneDir("L15"), ".supervisor", "automate", `${RUN}-L15.md`), LIVE.l15_run_file_head);
}

/** Studio's `lane_answered` records of the live defers before `before` (the fixture's payloads, paths as data). */
function recordDefers(before: string): void {
  for (const d of LIVE.defers) {
    if (d.at >= before) continue;
    store.prepare("INSERT INTO events (kind, payload_json, at) VALUES ('lane_answered', ?, ?)").run(JSON.stringify({ ...d.payload, lane_run: 1 }), d.at);
  }
}

beforeEach(() => {
  resetRunFileSweep();
  tmp = mkdtempSync(join(tmpdir(), "studio-d178-"));
  lwInstall = join(tmp, "lw-install");
  mkdirSync(join(lwInstall, ".claude-plugin"), { recursive: true });
  writeFileSync(join(lwInstall, ".claude-plugin", "plugin.json"), JSON.stringify({ name: "loomwright", version: "18.40.0" }));
  store = new Store({ dataDir: join(tmp, "data") });
  checkout = makeCheckout(tmp, "loomwright", "https://github.com/vikashruhilgit/loomwright.git");
  ws = Number(store.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, 'vikashruhilgit/loomwright', ?, ?)").run(checkout, T0.toISOString(), T0.toISOString()).lastInsertRowid);
  store.prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES (?, ?, 'turtle', 'crew-teal', 'active', 'owner', '{}')").run(MANAGER, MANAGER);
  store.prepare("INSERT INTO loomwright_project_crew (workspace_id, manager, set_at) VALUES (?, ?, ?)").run(ws, MANAGER, T0.toISOString());
  writeManagerSettings(store.dataDir, MANAGER);
  coord = session(MANAGER, "completed");
  store
    .prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(resolvedPath(checkout), RUN, coord, MANAGER, "/loomwright:automate --backlog b --parallel 5", T0.toISOString());
  expect(setQuestionSettings(store, ws, { allowed_kinds: [], auto_mode: true }, CATALOG, T0)).toEqual({ ok: true });
  inbox = [];
});

afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe("reading an AUT-OVERLAP question (live texts, Loomwright 18.x)", () => {
  it("names the asking lane, the item and the lanes it shares files with, in every live wording", () => {
    expect(LIVE.questions.map((q) => overlapLaneOf(q.question))).toEqual(["L18", "L19", "L20"]);
    expect(LIVE.questions.map((q) => overlapPeersOf(q.question))).toEqual([["L15", "L19"], ["L15"], ["L15"]]);
    expect(overlapItemOf(Q18.question)).toBe(ITEM);
    expect(overlapItemOf(Q20.question)).toBe(ITEM);
    // The coordinator's relay (#311) names the item by its title only.
    expect(overlapItemOf(Q19.question)).toBeNull();
    expect(LIVE.questions.every((q) => q.header === OVERLAP_HEADER)).toBe(true);
  });

  it("reads nothing from another gate's text or text with no 'shares … with'", () => {
    expect(overlapPeersOf("L3 asks to save the plan with L4 watching")).toEqual([]);
    expect(overlapPeersOf(null)).toEqual([]);
    expect(overlapLaneOf("The lane L2 is held")).toBeNull();
    expect(overlapPeersOf("L2 shares a.sh with L2 and L5 running beside it")).toEqual(["L5"]);
  });
});

describe("the facts the kernel reads (D178)", () => {
  it("pins the live case at L20 (00:07Z): L15 escalated with PR #1284, and L18 and L19 deferred on the same item", () => {
    writeRun();
    recordDefers(Q20.requested_at);
    const facts = overlapFacts(store, { checkout: resolvedPath(checkout), runId: RUN, kind: OVERLAP_HEADER, question: Q20.question, lane: "L20" });
    expect(facts).toEqual({
      lane: "L20",
      item: ITEM,
      peers: [{ lane: "L15", read: { state: "escalated", pr: PR_1284 } }],
      defers: [
        expect.objectContaining({ lane: "L18", at: "2026-12-22T18:49:21.335Z", by: "lw-manager", line: expect.stringContaining("deferred L18") }),
        expect.objectContaining({ lane: "L19", at: "2026-12-22T18:51:17.408Z", by: "lw-manager", line: expect.stringContaining("the lane is removed") }),
      ],
    });
    const text = overlapFactLines(facts, MANAGER).join("\n");
    expect(text).toContain(`L15 reads escalated and its run file names PR ${PR_1284}: that lane's PR is already up`);
    expect(text).toContain(`${ITEM} was deferred 2 times earlier in this run`);
    expect(text).toContain("L20 is the latest");
    expect(text).toContain("left its saved Launch Pad brief in the run's salvage folder");
    expect(text).toContain(`memory/${MANAGER}/preferences.md`);
    // Facts only: no pick, no recommendation (invariant 1).
    expect(text).not.toMatch(/recommend|you should|prefer Serialize|answer Serialize/i);
  });

  it("reads the relay card's item from the run's lane table when its text names only the title (#311, L19)", () => {
    writeRun([["L15", "generic-claim-budget/x.md", "launched"], ["L19", ITEM.replace(".supervisor/requirements/", ""), "launched"]]);
    recordDefers(Q19.requested_at);
    const facts = overlapFacts(store, { checkout: resolvedPath(checkout), runId: RUN, kind: OVERLAP_HEADER, question: Q19.question });
    expect(facts).toMatchObject({ lane: "L19", item: ITEM, peers: [{ lane: "L15", read: { state: "escalated", pr: PR_1284 } }], defers: [{ lane: "L18" }] });
  });

  it("lists only accepted defers of the same item in the same run, never the asking lane's own", () => {
    recordDefers("9999");
    store.prepare("INSERT INTO events (kind, payload_json, at) VALUES ('lane_answered', ?, ?)").run(JSON.stringify({ lane: "L9", lane_run: 1, parent_run_id: RUN, decision: "defer", ok: true, line: "lane-scope-decide: deferred L9 — .supervisor/requirements/other.md leaves wave 1" }), "2026-12-22T10:00:00Z");
    store.prepare("INSERT INTO events (kind, payload_json, at) VALUES ('lane_answered', ?, ?)").run(JSON.stringify({ lane: "L8", lane_run: 1, parent_run_id: "automate-2026-12-01-000000", decision: "defer", ok: true, line: `deferred L8 — ${ITEM}` }), "2026-12-22T10:00:00Z");
    store.prepare("INSERT INTO events (kind, payload_json, at) VALUES ('lane_answered', ?, ?)").run(JSON.stringify({ lane: "L7", lane_run: 1, parent_run_id: RUN, decision: "defer", ok: false, line: `refused L7 — ${ITEM}` }), "2026-12-22T10:00:00Z");
    store.prepare("INSERT INTO events (kind, payload_json, at) VALUES ('lane_answered', ?, ?)").run(JSON.stringify({ lane: "L6", lane_run: 1, parent_run_id: RUN, decision: "serialize", ok: true, line: `L6 waits for L5 — ${ITEM}` }), "2026-12-22T10:00:00Z");
    // All four live defers are recorded: each asking lane sees the other three, never its own.
    expect(LIVE.defers.map((d) => d.payload.lane)).toEqual(["L18", "L19", "L20", "L21"]);
    expect(priorDefersOf(store, resolvedPath(checkout), RUN, ITEM, "L22").map((d) => d.lane)).toEqual(["L18", "L19", "L20", "L21"]);
    expect(priorDefersOf(store, resolvedPath(checkout), RUN, ITEM, "L20").map((d) => d.lane)).toEqual(["L18", "L19", "L21"]);
  });

  it("never reads another project's defers under the same run id (run ids are not unique across checkouts)", () => {
    // A second project whose run Loomwright named the same second: its own lane_runs row (id 2), its own defers.
    const other = makeCheckout(tmp, "other-project", "https://github.com/o/other.git");
    const otherRun = Number(
      store
        .prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, ?, ?, ?)")
        .run(resolvedPath(other), RUN, coord, MANAGER, "/loomwright:automate --backlog b --parallel 5", T0.toISOString()).lastInsertRowid,
    );
    for (const d of LIVE.defers.slice(0, 2)) {
      store.prepare("INSERT INTO events (kind, payload_json, at) VALUES ('lane_answered', ?, ?)").run(JSON.stringify({ ...d.payload, lane_run: otherRun }), d.at);
    }
    expect(priorDefersOf(store, resolvedPath(checkout), RUN, ITEM, "L20")).toEqual([]);
    expect(priorDefersOf(store, resolvedPath(other), RUN, ITEM, "L20").map((d) => d.lane)).toEqual(["L18", "L19"]);
    // A record with no lane_run can't be placed in a project, so it is never counted.
    store.prepare("INSERT INTO events (kind, payload_json, at) VALUES ('lane_answered', ?, ?)").run(JSON.stringify({ lane: "L5", parent_run_id: RUN, decision: "defer", ok: true, line: `deferred L5 — ${ITEM}` }), "2026-12-22T10:00:00Z");
    expect(priorDefersOf(store, resolvedPath(checkout), RUN, ITEM, "L20")).toEqual([]);
    // A checkout with no lane_runs row for the run reads none.
    expect(priorDefersOf(store, join(tmp, "nowhere"), RUN, ITEM, "L20")).toEqual([]);
    // And the wake's facts for this project stay free of the other project's defers.
    writeRun();
    expect(overlapFacts(store, { checkout: resolvedPath(checkout), runId: RUN, kind: OVERLAP_HEADER, question: Q20.question, lane: "L20" })?.defers).toEqual([]);
  });

  it("says nothing for another gate, an unknown run, or an overlap it can read nothing about", () => {
    writeRun();
    expect(overlapFacts(store, { checkout: resolvedPath(checkout), runId: RUN, kind: "LP-SAVE", question: Q20.question })).toBeUndefined();
    expect(overlapFacts(store, { checkout: resolvedPath(checkout), runId: undefined, kind: OVERLAP_HEADER, question: Q20.question })).toBeUndefined();
    const none = overlapFacts(store, { checkout: resolvedPath(checkout), runId: RUN, kind: OVERLAP_HEADER, question: "L20 shares a.sh with L30 running beside it.", lane: "L20" });
    expect(none).toEqual({ lane: "L20", item: ITEM, peers: [{ lane: "L30", read: null }], defers: [] });
    expect(overlapFactLines(none, MANAGER)).toEqual([]);
  });

  it("names a peer with no PR as such, and with no earlier defer says nothing about salvage", () => {
    writeRun();
    writeFileSync(join(laneDir("L15"), ".supervisor", "automate", `${RUN}-L15.md`), `# Automate Run: ${RUN}-L15\n## Status: running\n## Current\n- item: .supervisor/requirements/x.md | status: running | pr: null | branch: b\n- pause_reason: null\n`);
    const text = overlapFactLines(overlapFacts(store, { checkout: resolvedPath(checkout), runId: RUN, kind: OVERLAP_HEADER, question: Q20.question, lane: "L20" }), MANAGER).join("\n");
    expect(text).toContain("L15 reads running and its run file names no PR yet.");
    expect(text).not.toContain("salvage");
  });
});

describe("the Manager's wakes carry the facts (D178)", () => {
  it("a held lane's AUT-OVERLAP (L20, approval #313's question) wakes the Manager with L15's PR and the earlier defers, outside the fence", async () => {
    writeRun();
    recordDefers(Q20.requested_at);
    inbox = [{ lane: "L20", tool_use_id: "scope_hold", question: Q20.question, asked_at: "2026-12-22T22:54:04Z", header: OVERLAP_HEADER, options: Q20.options }];
    expect(await notifyLaneQuestions(store, { run, installOf, now: () => T1 })).toBe(1);
    expect(wakeManagersOnRunEvents(store, T1, CATALOG)).toBeGreaterThanOrEqual(1);
    const text = (JSON.parse(store.prepare("SELECT payload_json FROM event_queue WHERE source_ref LIKE 'lw-manager-lane:%'").pluck().get() as string) as { text: string }).text;
    const facts = text.indexOf("Facts the kernel read about this overlap");
    expect(facts).toBeGreaterThan(-1);
    // Kernel text, after the question's data fence closes.
    expect(facts).toBeGreaterThan(text.lastIndexOf("AUT-OVERLAP: L20"));
    expect(text).toContain(`L15 reads escalated and its run file names PR ${PR_1284}`);
    expect(text).toContain("deferred 2 times earlier in this run");
    expect(text).toContain("  - L18 at 2026-12-22T18:49:21.335Z, chosen by lw-manager.");
    expect(text).toContain("  - L19 at 2026-12-22T18:51:17.408Z, chosen by lw-manager.");
  });

  it("the coordinator's AUT-OVERLAP card (#311, L19) wakes the Manager with the facts too", () => {
    writeRun([["L15", "generic-claim-budget/x.md", "launched"], ["L19", ITEM.replace(".supervisor/requirements/", ""), "launched"]]);
    recordDefers(Q19.requested_at);
    const runSess = session(MANAGER, "running");
    const payload = { agent: MANAGER, [AUTOMATE_RUN_KEY]: { kind: "backlog", checkout, repo: "vikashruhilgit/loomwright", workspace_id: ws, backlog: "b" } };
    const q = Number(store.prepare("INSERT INTO event_queue (kind, payload_json, status) VALUES ('message', ?, 'done')").run(JSON.stringify(payload)).lastInsertRowid);
    store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: runSess }));
    const questions = [{ question: Q19.question, header: OVERLAP_HEADER, multiSelect: false, options: Q19.options.map((label) => ({ label, description: "" })) }];
    const id = requestApproval(store, { agent: MANAGER, sessionId: runSess, action: questionAction(questions), payload: questionPayload(questions), source: "rail" }, T0).id;
    expect(wakeManagersOnRunEvents(store, T1, CATALOG)).toBeGreaterThanOrEqual(1);
    const text = (JSON.parse(store.prepare("SELECT payload_json FROM event_queue WHERE source_ref = ?").pluck().get(`lw-manager-question:${id}`) as string) as { text: string }).text;
    expect(text).toContain(`L15 reads escalated and its run file names PR ${PR_1284}`);
    expect(text).toContain(`${ITEM} was deferred once earlier in this run`);
    expect(text).toContain("L19 is the latest");
  });

  it("a lane question of another gate carries no overlap facts", async () => {
    writeRun();
    recordDefers(Q20.requested_at);
    inbox = [{ lane: "L20", tool_use_id: "toolu_save", question: "Save the plan?", asked_at: "2026-12-22T22:54:04Z", header: "LP-SAVE", options: ["Save and exit", "Refine further"] }];
    await notifyLaneQuestions(store, { run, installOf, now: () => T1 });
    wakeManagersOnRunEvents(store, T1, CATALOG);
    const text = (JSON.parse(store.prepare("SELECT payload_json FROM event_queue WHERE source_ref LIKE 'lw-manager-lane:%'").pluck().get() as string) as { text: string }).text;
    expect(text).not.toContain("Facts the kernel read about this overlap");
  });

  it("decides nothing: a Defer answer is still the Manager's to give and goes through as before", async () => {
    writeRun();
    recordDefers(Q20.requested_at);
    inbox = [{ lane: "L20", tool_use_id: "scope_hold", question: Q20.question, asked_at: "2026-12-22T22:54:04Z", header: OVERLAP_HEADER, options: Q20.options }];
    await notifyLaneQuestions(store, { run, installOf, now: () => T1 });
    const quote = "L20 defer to next wave";
    writeFileSync(join(automateDir(), `${RUN}.md`), `${readFileSync(join(automateDir(), `${RUN}.md`), "utf8")}## Progress\n- ${quote}\n`);
    const out = await answerLaneQuestion(
      store,
      session(MANAGER, "running"),
      {
        parent_run_id: RUN,
        lane: "L20",
        tool_use_id: "scope_hold",
        answer: "Serialize",
        note: "L15's PR is up.",
        citations: [{ file: join(automateDir(), `${RUN}.md`), quote }],
        prior_answers: [],
      },
      CATALOG,
      { run, installOf, envOf: () => ({ PATH: "/usr/bin" }), now: () => T1 },
    );
    expect(out).toMatchObject({ ok: true, answered: "lane" });
  });
});
