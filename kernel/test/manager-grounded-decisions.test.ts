// D96: the project Manager grounds its run decisions. Three live cases from run automate-2026-12-09-005520, each pinned
// with the session manager and brain handler the kernel runs (fake CLI, no model, no Loomwright):
//
// 1. Event 122534 / notification 402 (2026-12-14 16:39Z): Manager session 601 escalated L18's defer-or-drop question
//    "I found nothing in the run file that I can quote … my tools can't list the lane folders". Its Grep call failed
//    "No such tool available" (the CLI lists Glob and Grep only when `--allowedTools` names them; the kernel passed
//    none), and Read of the lane folder hit EISDIR. Now the wake session lists its charter's Glob and Grep, reads inside
//    its runs' paths only, and reads its projects' PRs through the kernel's GitHub read tools.
// 2. Session 604 (2026-12-15 02:27Z): the stop wake for coordinator 602 said "This run is not stalled" (the lane
//    watcher was armed), and the Manager repeated 602's "wave-build is running", though every one of 602's process
//    groups had ended with it. Now the wake states what the kernel sees running and claims "not stalled" only for that.
// 3. The same escalation had `approval_id: null`: a stop question has no card, so the owner got a notification alone.
//    Now it holds the owner a card carrying the recommendation and the evidence read.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { HookCallback, HookInput } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAgent } from "../src/agents/charter-files.js";
import { decideApproval, getApproval } from "../src/approvals/store.js";
import { ESCALATION_CARD_SOURCE, escalationDisplay, settleEscalationCards } from "../src/automate/escalation-card.js";
import { ESCALATION_RECOMMENDATION_MAX, MAX_CITATIONS, QUESTION_TOOLS, escalateRunQuestion, parseCatalog, setQuestionSettings } from "../src/automate/question-routing.js";
import type { CatalogRead } from "../src/automate/question-routing.js";
import { resetRunFileSweep, wakeManagersDueWork, wakeManagersOnRunEvents } from "../src/automate/run-events.js";
import { AUTOMATE_RUN_KEY, runReplyPrompt } from "../src/automate/run-sessions.js";
import { brainMessageHandler, getBrainMessageByQueueId } from "../src/brain/index.js";
import type { LoomwrightSummary } from "../src/brain/index.js";
import { Budget } from "../src/budget/index.js";
import { allowedToolsForJobs, buildToolCatalogue } from "../src/features/catalogue.js";
import { admissionFor, agentLimitsFor } from "../src/kernel.js";
import { getQueueRow, toQueuedEvent } from "../src/loop/queue.js";
import { runStep, runStepAsync } from "../src/loop/steps.js";
import type { EventContext } from "../src/loop/types.js";
import { resolvedPath } from "../src/protected-paths.js";
import { SessionManager } from "../src/sessions/index.js";
import { managerReadScope } from "../src/automate/manager-reads.js";
import { readScopeVerdict, searchToolOptIn } from "../src/sessions/read-scope.js";
import { Store } from "../src/store/index.js";
import type { FakeCall } from "./session-fakes.js";
import { fakeSessions, makePluginDir, stubProvider } from "./session-fakes.js";

const T0 = new Date("2026-12-14T16:38:36.000Z");
const RUN = "automate-2026-12-09-005520";
const MANAGER = "lwm";
const CATALOG: CatalogRead = { ok: true, version: "18.20.0", rows: parseCatalog("LP-SAVE-NOTE\tauto\tSave and exit|Discard\tp") };
const UNAVAILABLE: LoomwrightSummary = { ok: false, reason: "not_installed (test)" };
/** Coordinator 600's question, in its words (event 122534's reason names it). */
const STOP_WORDS = "L18 has no PR: Launch Pad was blocked, and wave-build refuses while L18 still holds a wave item. Defer L18 to the next wave, or drop it?";
/** The lane's own run file, as Loomwright writes one for a blocked lane (the evidence 601 could not list). */
const L18_RUN_FILE = "# Automate Run: automate-2026-12-09-005520-L18\n## Status: paused\n- pause_reason: no_pr_stop\n- owner answer: Refine offline (the requirement needs refining before it is planned again)\n";

let tmp: string;
let store: Store;
let manager: SessionManager;
let fakes: ReturnType<typeof fakeSessions>;
let checkout: string;
let lanes: string;
let memory: string;
let ws: number;
let clock: Date;

beforeEach(() => {
  resetRunFileSweep();
  clock = T0;
  tmp = mkdtempSync(join(tmpdir(), "studio-d96-"));
  store = new Store({ dataDir: join(tmp, "data") });
  const home = join(tmp, "home");
  mkdirSync(home);
  checkout = join(tmp, "work", "loomwright");
  mkdirSync(join(checkout, ".supervisor", "automate"), { recursive: true });
  writeFileSync(join(checkout, ".supervisor", "automate", `${RUN}.md`), `# Automate Run: ${RUN} — all open backlog items (parallel 3)\n## Status: running\n## Run Config\n- parallel: 3\n## Current\n- item: null | status: null | pr: null | branch: null\n- pause_reason: null\n`);
  lanes = join(tmp, "work", "loomwright-lanes", RUN);
  mkdirSync(join(lanes, "L18", ".supervisor", "automate"), { recursive: true });
  writeFileSync(join(lanes, "L18", ".supervisor", "automate", `${RUN}-L18.md`), L18_RUN_FILE);
  mkdirSync(join(tmp, "secrets"));
  writeFileSync(join(tmp, "secrets", "token.txt"), "not the Manager's to read\n");
  ws = Number(store.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, 'vikashruhilgit/loomwright', ?, ?)").run(checkout, T0.toISOString(), T0.toISOString()).lastInsertRowid);
  // The live lw-manager's charter: Read, Glob and Grep, the kernel reads, the answer tools; no Bash, no GitHub grant.
  const charter = {
    id: MANAGER,
    display_name: "LW Manager",
    avatar: { shape: "turtle", hue: "crew-teal" },
    persona: "The Manager for a Loomwright project.",
    duties: ["Keep track of the project's runs."],
    boundaries: ["Never merges."],
    model: "claude-sonnet-5-5",
    permission_mode: "default",
    tool_policy: { allowedTools: ["Read", "Glob", "Grep", ...allowedToolsForJobs(buildToolCatalogue(QUESTION_TOOLS), ["answer_run_questions"])], allowedBashPrefixes: [], never: ["gh_api_write"] },
    limits: { sessions_at_once: 1 },
    workspaces: [checkout],
  };
  expect(createAgent(store, store.dataDir, charter, { by: "owner" }, T0).ok).toBe(true);
  memory = join(store.dataDir, "memory", MANAGER);
  store.prepare("INSERT INTO loomwright_project_crew (workspace_id, manager, set_at) VALUES (?, ?, ?)").run(ws, MANAGER, T0.toISOString());
  store.prepare("INSERT INTO loomwright_action_modes (workspace_id, action, mode, set_at, set_by) VALUES (?, 'automate', 'ask', ?, 'owner')").run(ws, T0.toISOString());
  expect(setQuestionSettings(store, ws, { allowed_kinds: [], auto_mode: true }, CATALOG, new Date("2026-12-14T00:00:00.000Z"))).toEqual({ ok: true });
  const provider = stubProvider();
  const budget = new Budget({ store, authProvider: provider, agentLimits: agentLimitsFor(store.dataDir) }, { now: () => clock });
  fakes = fakeSessions();
  manager = new SessionManager(
    { store, authProvider: provider, loomwrightPath: makePluginDir(tmp), stopGraceMs: 10, baseEnv: { PATH: "/usr/bin" }, admission: admissionFor(budget, provider.id) },
    { ...fakes.deps, homeDir: home, now: () => clock },
  );
});

afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

/** A kernel run session of the Manager that ended its turn (coordinator 600 / 602), with its last words. */
function stoppedCoordinator(words: string): number {
  const id = Number(store.prepare("INSERT INTO sessions (agent, status, cwd, started_at, ended_at) VALUES (?, 'completed', ?, ?, ?)").run(MANAGER, checkout, T0.toISOString(), new Date(T0.getTime() + 60_000).toISOString()).lastInsertRowid);
  const q = Number(store.prepare("INSERT INTO event_queue (kind, payload_json, status) VALUES ('message', ?, 'done')").run(JSON.stringify({ agent: MANAGER, [AUTOMATE_RUN_KEY]: { kind: "resume", run_id: RUN, checkout, repo: "vikashruhilgit/loomwright", workspace_id: ws } })).lastInsertRowid);
  store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: id }));
  store.prepare("INSERT INTO session_output (session_id, seq, kind, payload_json) VALUES (?, 1, 'assistant_text', ?)").run(id, JSON.stringify({ text: words }));
  store.prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, ?, ?, ?)").run(resolvedPath(checkout), RUN, id, MANAGER, "/loomwright:automate --backlog b --parallel 3", T0.toISOString());
  return id;
}

const wakeOf = (ref: string): { id: number; text: string } => {
  const row = store.prepare<[string], { id: number; payload_json: string }>("SELECT id, payload_json FROM event_queue WHERE source_ref = ?").get(ref);
  expect(row, `a wake ${ref}`).toBeDefined();
  return { id: (row as { id: number }).id, text: (JSON.parse((row as { payload_json: string }).payload_json) as { text: string }).text };
};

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

async function deliver(id: number): Promise<void> {
  await brainMessageHandler({ now: () => clock, timeZone: () => "UTC", loomwright: () => UNAVAILABLE })(eventCtx(id));
}

/** `call`'s PreToolUse gate for any tool, as the CLI calls it from `cwd`. */
function gate(call: FakeCall, cwd: string): (tool: string, input: Record<string, unknown>) => Promise<{ permissionDecision: string; permissionDecisionReason: string }> {
  const hook = call.options.hooks?.PreToolUse?.[0]?.hooks[0] as HookCallback;
  return async (tool, input) => {
    const hi = { hook_event_name: "PreToolUse", tool_name: tool, tool_input: input, tool_use_id: "toolu_1", session_id: "s", transcript_path: "/dev/null", cwd } as unknown as HookInput;
    return ((await hook(hi, "toolu_1", { signal: new AbortController().signal })) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } }).hookSpecificOutput;
  };
}

describe("1. read access, never write (event 122534)", () => {
  it("the Manager's wake lists its charter's Glob and Grep, and reads the lane folders, the run file and its PRs, and nothing else", async () => {
    const coordinator = stoppedCoordinator(STOP_WORDS);
    wakeManagersOnRunEvents(store, clock, CATALOG);
    const wake = wakeOf(`lw-manager-stop:${coordinator}`);
    await deliver(wake.id);
    expect(getBrainMessageByQueueId(store, wake.id)?.status).toBe("running");
    const call = fakes.calls[fakes.calls.length - 1] as FakeCall;
    // The CLI lists Glob and Grep only when --allowedTools names them (probed on 2.1.284): the session's policy grants them.
    expect(call.options.allowedTools).toEqual(["Glob", "Grep"]);
    const g = gate(call, memory);
    // The lane folder L18 (601 hit EISDIR on Read; Glob now lists it) and the lane's run file.
    expect((await g("Glob", { pattern: "**/*.md", path: lanes })).permissionDecision).toBe("allow");
    expect((await g("Grep", { pattern: "L18", path: join(checkout, ".supervisor", "automate") })).permissionDecision).toBe("allow");
    expect((await g("Read", { file_path: join(lanes, "L18", ".supervisor", "automate", `${RUN}-L18.md`) })).permissionDecision).toBe("allow");
    expect((await g("Read", { file_path: join(memory, "notes.md") })).permissionDecision).toBe("allow");
    // The PR's checks and review comments, through the kernel's read tools, for the project's own repo only.
    expect((await g("mcp__kernel__kernel_github_pr_get", { repo: "vikashruhilgit/loomwright", number: 1195, checks: true })).permissionDecision).toBe("allow");
    expect((await g("mcp__kernel__kernel_github_pr_comments", { repo: "vikashruhilgit/loomwright", number: 1195 })).permissionDecision).toBe("allow");
    const otherRepo = await g("mcp__kernel__kernel_github_pr_comments", { repo: "vendsy/hub", number: 1 });
    expect(otherRepo).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: expect.stringMatching(/^read_scope: /) });
    // Outside its runs' paths: refused, whatever the charter's Read says.
    const outside = await g("Read", { file_path: join(tmp, "secrets", "token.txt") });
    expect(outside).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: expect.stringMatching(/^read_scope: .* is outside what a Manager reads/) });
    expect((await g("Glob", { pattern: `${tmp}/secrets/*` })).permissionDecision).toBe("deny");
    expect((await g("Glob", { pattern: "../../../**", path: lanes })).permissionDecision).toBe("deny");
    // Never write: the charter grants no write tool, and the scope widens nothing.
    expect((await g("Write", { file_path: join(lanes, "L18", "x.md"), content: "x" })).permissionDecision).toBe("deny");
    expect((await g("Bash", { command: "ls" })).permissionDecision).toBe("deny");
    // The wake names where the lane folders are.
    expect(wake.text).toContain(`the run's lane folders ${resolvedPath(lanes)}`);
  });

  it("a wake whose agent no longer manages a project fails closed: it reads nothing, and is dropped at delivery", async () => {
    const coordinator = stoppedCoordinator(STOP_WORDS);
    wakeManagersOnRunEvents(store, clock, CATALOG);
    const wake = wakeOf(`lw-manager-stop:${coordinator}`);
    // While the wake was queued, the owner gave the project to another crew member.
    store.prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES ('other', 'Other', 'crab', 'crew-teal', 'active', 'owner', '{}')").run();
    store.prepare("UPDATE loomwright_project_crew SET manager = 'other' WHERE workspace_id = ?").run(ws);
    // The scope never falls back to the charter's plain reads: with no project it names no root and no repo.
    expect(managerReadScope(store, MANAGER, memory)).toEqual({ roots: [], repos: [] });
    expect(readScopeVerdict({ roots: [], repos: [] }, "Read", { file_path: join(tmp, "secrets", "token.txt") }, undefined).ok).toBe(false);
    const before = fakes.calls.length;
    await deliver(wake.id);
    // No session starts for it, and its message records why (D78's stale-wake record).
    expect(fakes.calls.length).toBe(before);
    expect(getBrainMessageByQueueId(store, wake.id)).toMatchObject({ status: "failed", detail: `stale_wake: ${MANAGER} manages no project now` });
  });

  it("a session that is not a Manager wake gets no read scope (a coordinator reads as before)", () => {
    expect(searchToolOptIn(["Read", "Bash"])).toEqual([]);
    expect(searchToolOptIn(["Grep", "Read"])).toEqual(["Grep"]);
    // A symlink inside a root that points outside it is read as where it points.
    const scope = { roots: [lanes], repos: [] };
    expect(readScopeVerdict(scope, "Read", { file_path: join(lanes, "L18", ".supervisor", "automate", `${RUN}-L18.md`) }, undefined)).toEqual({ ok: true });
    expect(readScopeVerdict(scope, "Read", { file_path: join(lanes, "..", "..", "..", "secrets", "token.txt") }, undefined).ok).toBe(false);
    expect(readScopeVerdict(scope, "Edit", { file_path: "/etc/hosts" }, undefined)).toEqual({ ok: true });
    // A link inside a root that points outside it (probe p22: the CLI's Glob and Grep never follow one they walk past,
    // so only a call that names the link as its path could reach outside, and the gate resolves that path).
    const outside = join(tmp, "outside-scope");
    mkdirSync(outside, { recursive: true });
    symlinkSync(outside, join(lanes, "dirlink"));
    symlinkSync(join(outside, "secret.txt"), join(lanes, "filelink.txt"));
    writeFileSync(join(outside, "secret.txt"), "OUTSIDE\n");
    for (const [tool, input] of [
      ["Glob", { pattern: "**/*", path: join(lanes, "dirlink") }],
      ["Glob", { pattern: join(lanes, "dirlink", "**", "*") }],
      ["Grep", { pattern: "OUTSIDE", path: join(lanes, "dirlink") }],
      ["Grep", { pattern: "OUTSIDE", path: join(lanes, "filelink.txt") }],
      ["Read", { file_path: join(lanes, "filelink.txt") }],
    ] as const) {
      expect(readScopeVerdict(scope, tool, input, undefined).ok, `${tool} ${JSON.stringify(input)}`).toBe(false);
    }
  });
});

describe("2. verify before trusting (session 604)", () => {
  // The stop wake's own facts (what the stopped session left running) are D95's (`sessionWorkFacts`); this side gives the
  // Manager the reads and the rule to check a session's claims against the run's own files and PRs.
  it("the stop wake tells the Manager a session's words about the run are claims, and where to check them", () => {
    const coordinator = stoppedCoordinator("Wave 6 is converted and `wave-build` is running in the background. I'll relay its result when it finishes.");
    wakeManagersOnRunEvents(store, clock, CATALOG);
    const { text } = wakeOf(`lw-manager-stop:${coordinator}`);
    expect(text).toContain("is a claim, not a fact");
    expect(text).toContain("kernel_github_pr_get with checks: true");
    expect(text).toContain(lanes);
  });
});

describe("3. escalate as a card (approval_id null, notification 402)", () => {
  let evidence: { file: string; quote: string }[] = [];
  beforeEach(() => {
    evidence = [{ file: join(lanes, "L18", ".supervisor", "automate", `${RUN}-L18.md`), quote: "owner answer: Refine offline" }];
  });
  const managerSession = (): number => Number(store.prepare("INSERT INTO sessions (agent, status, cwd) VALUES (?, 'running', ?)").run(MANAGER, memory).lastInsertRowid);
  const cards = (): { id: number; status: string; payload_json: string; display: string | null }[] =>
    store
      .prepare<[string], { id: number; status: string; payload_json: string; display: string | null }>(
        `SELECT a.id, a.status, a.payload_json, (SELECT json_extract(e.payload_json, '$.display') FROM events e WHERE e.kind = 'approval_requested' AND json_extract(e.payload_json, '$.id') = a.id) AS display
           FROM approvals a WHERE json_extract(a.payload_json, '$.source') = ? ORDER BY a.id`,
      )
      .all(ESCALATION_CARD_SOURCE);

  it("a stop question's escalation holds one owner card with the recommendation and evidence; Approve sends the recommendation as the owner's reply", () => {
    const coordinator = stoppedCoordinator(STOP_WORDS);
    const r = escalateRunQuestion(store, managerSession(), { session_id: coordinator, ground: "diversion", reason: "Both choices change the queue.", recommendation: "Defer L18 to the next wave", evidence }, clock);
    expect(r).toMatchObject({ ok: true, escalated: true, card_created: true });
    const [card] = cards();
    expect(card).toBeDefined();
    expect(r).toMatchObject({ approval_id: card?.id });
    expect(card?.display).toContain("Recommendation: Defer L18 to the next wave");
    expect(card?.display).toContain(`- ${evidence[0]?.file}: "owner answer: Refine offline"`);
    expect(card?.display).toContain(STOP_WORDS);
    const ev = store.prepare<[], string>("SELECT payload_json FROM events WHERE kind = 'run_question_escalated' ORDER BY id DESC LIMIT 1").pluck().get();
    expect(JSON.parse(ev as string)).toMatchObject({ approval_id: null, card: card?.id, recommendation: "Defer L18 to the next wave" });
    const note = store.prepare<[], string>("SELECT body FROM notifications ORDER BY id DESC LIMIT 1").pluck().get();
    expect(note).toContain(`approval ${card?.id} in Approvals carries the Manager's recommendation`);
    // A second escalation of the same question names the same card.
    expect(escalateRunQuestion(store, managerSession(), { session_id: coordinator, ground: "cannot_answer", reason: "still yours" }, clock)).toMatchObject({ ok: true, approval_id: card?.id, card_created: false });
    expect(cards()).toHaveLength(1);
    // The owner approves: the recommendation reaches coordinator 600 as the owner's reply, once.
    decideApproval(store, { id: card?.id as number, decision: "once", by: "owner" }, clock);
    expect(settleEscalationCards(store, clock)).toEqual([{ approval_id: card?.id, outcome: "replied" }]);
    const reply = store.prepare<[string], string>("SELECT payload_json FROM event_queue WHERE source_ref = ?").pluck().get(`lw-escalation-reply:${card?.id}`);
    expect(JSON.parse(reply as string)[AUTOMATE_RUN_KEY]).toMatchObject({ kind: "continue", session: coordinator });
    expect(reply).toContain("Defer L18 to the next wave");
    expect(settleEscalationCards(store, clock)).toEqual([]);
  });

  it("the card shows exactly the recommendation Approve sends, and one longer than the card shows is refused", () => {
    const coordinator = stoppedCoordinator(STOP_WORDS);
    // Over the card's limit: refused, nothing held, so nothing unseen can be sent.
    const long = `Defer L18. ${"x".repeat(ESCALATION_RECOMMENDATION_MAX)}`;
    expect(escalateRunQuestion(store, managerSession(), { session_id: coordinator, ground: "diversion", reason: "r", recommendation: long, evidence }, clock)).toMatchObject({ ok: false, error: "recommendation_too_long" });
    expect(cards()).toHaveLength(0);
    // At the limit, with a CR and outer spaces: the card and the reply carry one string.
    const body = `Defer L18 to the next wave.\r\nWhy: ${"y".repeat(ESCALATION_RECOMMENDATION_MAX - 40)}`;
    const given = `  ${body}  `;
    expect(escalateRunQuestion(store, managerSession(), { session_id: coordinator, ground: "diversion", reason: "r", recommendation: given, evidence }, clock)).toMatchObject({ ok: true, card_created: true });
    const [card] = cards();
    const display = card?.display ?? "";
    const shownText = display.slice(display.indexOf("Recommendation: ") + "Recommendation: ".length, display.indexOf("\nWhy it is yours: "));
    expect(shownText.length).toBeGreaterThan(900);
    decideApproval(store, { id: card?.id as number, decision: "once", by: "owner" }, clock);
    expect(settleEscalationCards(store, clock)).toEqual([{ approval_id: card?.id, outcome: "replied" }]);
    const reply = JSON.parse(store.prepare<[string], string>("SELECT payload_json FROM event_queue WHERE source_ref = ?").pluck().get(`lw-escalation-reply:${card?.id}`) as string)[AUTOMATE_RUN_KEY] as { prompt: string };
    expect(reply.prompt).toBe(runReplyPrompt(shownText));
  });

  it("the due-work pass settles a decided card even when no project has question settings saved", async () => {
    const coordinator = stoppedCoordinator(STOP_WORDS);
    expect(escalateRunQuestion(store, managerSession(), { session_id: coordinator, ground: "diversion", reason: "r", recommendation: "Defer L18 to the next wave", evidence }, clock)).toMatchObject({ ok: true, card_created: true });
    const [card] = cards();
    // The owner cleared the project's question settings after the card was held; the card is still theirs to decide.
    store.prepare("DELETE FROM project_question_settings").run();
    decideApproval(store, { id: card?.id as number, decision: "once", by: "owner" }, clock);
    await wakeManagersDueWork({ store, now: () => clock });
    const reply = store.prepare<[string], string>("SELECT payload_json FROM event_queue WHERE source_ref = ?").pluck().get(`lw-escalation-reply:${card?.id}`);
    expect(reply).toContain("Defer L18 to the next wave");
  });

  it("a card with a long reason and evidence still shows the whole recommendation, how to decide and the question", () => {
    const question = `Wave 6 conflicts on L18. ${"q".repeat(3_000)} Which do you want?`;
    const input = {
      manager: MANAGER, workspace_id: ws, run_id: RUN, checkout, target: { kind: "stop" as const, session: 600 }, question,
      reason: `Both choices change the queue. ${"r".repeat(1_500)}`, ground: "diversion", recommendation: `Defer L18. ${"d".repeat(ESCALATION_RECOMMENDATION_MAX - 11)}`,
      evidence: Array.from({ length: MAX_CITATIONS }, (_, i) => ({ file: join(lanes, `L${i}`, "x".repeat(800), "run.md"), quote: `quote ${i} ${"e".repeat(400)}` })),
    };
    const display = escalationDisplay(input);
    expect(display.length).toBeLessThanOrEqual(6_000);
    expect(display).toContain(`Recommendation: ${input.recommendation}\n`);
    expect(display).toContain("Approve: the kernel sends the Manager's recommendation to the run as your reply, and the run goes on.");
    expect(display).toContain("Deny: nothing is sent");
    expect(display).toContain("The question, as session 600's last words put it (in plain words: Studio leaves out commands, file paths and tool names):");
    expect(display).toContain("Wave 6 conflicts on L18.");
    // What was shortened says so.
    expect(display).toContain("(cut)");
  });

  it("a risky or diversion escalation that becomes a card must carry a recommendation and verbatim evidence", () => {
    const coordinator = stoppedCoordinator(STOP_WORDS);
    expect(escalateRunQuestion(store, managerSession(), { session_id: coordinator, ground: "risky", reason: "drops work" }, clock)).toMatchObject({ ok: false, error: "recommendation_required" });
    expect(escalateRunQuestion(store, managerSession(), { session_id: coordinator, ground: "risky", reason: "drops work", recommendation: "Defer" }, clock)).toMatchObject({ ok: false, error: "evidence_required" });
    expect(escalateRunQuestion(store, managerSession(), { session_id: coordinator, ground: "risky", reason: "drops work", recommendation: "Defer", evidence: [{ file: evidence[0]?.file as string, quote: "a quote that is not in the file" }] }, clock)).toMatchObject({ ok: false, error: "citation_refused" });
    expect(cards()).toEqual([]);
    // cannot_answer may carry neither: the card says so.
    expect(escalateRunQuestion(store, managerSession(), { session_id: coordinator, ground: "cannot_answer", reason: "nothing to quote" }, clock)).toMatchObject({ ok: true, card_created: true });
    expect(cards()[0]?.display).toContain("Recommendation: none.");
  });

  it("the card is withdrawn once the owner replies in words; a decided card with no recommendation sends nothing", () => {
    const coordinator = stoppedCoordinator(STOP_WORDS);
    escalateRunQuestion(store, managerSession(), { session_id: coordinator, ground: "cannot_answer", reason: "nothing to quote" }, clock);
    const id = cards()[0]?.id as number;
    // The owner's Reply queues a continuation of 600: the question moved on without the card.
    store.prepare("INSERT INTO event_queue (kind, payload_json) VALUES ('message', ?)").run(JSON.stringify({ agent: MANAGER, [AUTOMATE_RUN_KEY]: { kind: "continue", session: coordinator, run_id: RUN, checkout } }));
    expect(settleEscalationCards(store, clock)).toEqual([{ approval_id: id, outcome: "withdrawn" }]);
    expect(getApproval(store, id)).toMatchObject({ status: "denied", decided_by: "kernel" });
  });

  // D106, live 2026-12-15 (run automate-2026-12-09-005520): Manager 630 raised #195 for coordinator 629's stop at
  // 13:35:19Z; a second wake for the same merged wave PR (#1206, already woken for at 13:29:45Z) started 631 at
  // 13:36:06Z, and the next pass withdrew #195 as `run_moved_on: session 631`. The owner never saw it.
  describe("D106: a later session withdraws the card only after news", () => {
    const WAVE_KEY = "wave https://github.com/vikashruhilgit/loomwright/pull/1206 merged";
    const ev = (kind: string, payload: Record<string, unknown>, session: number | null = null): number =>
      Number(store.prepare("INSERT INTO events (kind, actor, session_id, payload_json) VALUES (?, 'kernel', ?, ?)").run(kind, session, JSON.stringify(payload)).lastInsertRowid);
    const laneRun = (): number => store.prepare<[string], number>("SELECT id FROM lane_runs WHERE parent_run_id = ?").pluck().get(RUN) as number;
    /** A resume of the run in the queue, already handled (its session is `startSession`'s). */
    function laterSession(sourceRef: string | null, extra: Record<string, unknown> = {}): { queue: number } {
      const q = Number(store.prepare("INSERT INTO event_queue (kind, payload_json, status, source_ref) VALUES ('message', ?, 'done', ?)").run(JSON.stringify({ agent: MANAGER, [AUTOMATE_RUN_KEY]: { kind: "resume", run_id: RUN, checkout, repo: "vikashruhilgit/loomwright", workspace_id: ws, ...extra } }), sourceRef).lastInsertRowid);
      return { queue: q };
    }
    /** The run session queue row `q` started, with its start recorded. */
    function startSession(q: number, status = "completed"): number {
      const id = Number(store.prepare("INSERT INTO sessions (agent, status, cwd) VALUES (?, ?, ?)").run(MANAGER, status, checkout).lastInsertRowid);
      store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: id }));
      ev("session_status", { from: null, to: "starting" }, id);
      return id;
    }
    function stopped(): { coordinator: number; card: number } {
      const coordinator = stoppedCoordinator(STOP_WORDS);
      // 629's own wake for the merge (13:29:45Z) and its end (13:34:34Z).
      ev("coordinator_wake", { lane_run: laneRun(), parent_run_id: RUN, checkout, keys: [WAVE_KEY], queue_id: 1, joined: false, via: "loomwright_auto_resume" }, coordinator);
      ev("session_status", { from: "running", to: "completed", reason: "result_success" }, coordinator);
      const r = escalateRunQuestion(store, managerSession(), { session_id: coordinator, ground: "cannot_answer", reason: "the answer cap is reached", recommendation: "Tell the run to start", evidence }, clock);
      expect(r).toMatchObject({ ok: true, card_created: true });
      return { coordinator, card: (r as unknown as { approval_id: number }).approval_id };
    }

    it("the live race: a session the repeated merge wake started leaves the card the owner's", () => {
      const { card } = stopped();
      const { queue } = laterSession(`lw-coordinator-wake:${laneRun()}:77`, { coordinator_wake: laneRun() });
      ev("coordinator_wake", { lane_run: laneRun(), parent_run_id: RUN, checkout, keys: [WAVE_KEY], queue_id: queue, joined: false, via: "loomwright_auto_resume" });
      startSession(queue, "running");
      expect(settleEscalationCards(store, clock)).toEqual([]);
      expect(getApproval(store, card)).toMatchObject({ status: "pending" });
    });

    it("a later session after news withdraws it, naming the news: the owner's Resume", () => {
      const { card } = stopped();
      const { queue } = laterSession(null);
      const enq = ev("event_enqueued", { queue_id: queue, kind: "message" });
      const later = startSession(queue);
      expect(settleEscalationCards(store, clock)).toEqual([{ approval_id: card, outcome: "withdrawn" }]);
      const why = store.prepare<[], string>("SELECT json_extract(payload_json, '$.why') FROM events WHERE kind = 'manager_escalation_settled'").pluck().get();
      expect(why).toBe(`run_moved_on: session ${later} after owner_resume: event ${enq}`);
    });

    it("a later session after a lane event never woken for before withdraws it", () => {
      const { card } = stopped();
      const { queue } = laterSession(`lw-coordinator-wake:${laneRun()}:78`, { coordinator_wake: laneRun() });
      ev("coordinator_wake", { lane_run: laneRun(), parent_run_id: RUN, checkout, keys: ["state L19 scope_hold"], queue_id: queue, joined: false });
      startSession(queue);
      expect(settleEscalationCards(store, clock)).toEqual([{ approval_id: card, outcome: "withdrawn" }]);
    });

    it("a newer stop of the run with its own card supersedes it, so the owner sees one card, the current one", () => {
      const { card } = stopped();
      const { queue } = laterSession(`lw-coordinator-wake:${laneRun()}:77`, { coordinator_wake: laneRun() });
      ev("coordinator_wake", { lane_run: laneRun(), parent_run_id: RUN, checkout, keys: [WAVE_KEY], queue_id: queue, joined: false });
      const later = startSession(queue);
      store.prepare("INSERT INTO session_output (session_id, seq, kind, payload_json) VALUES (?, 1, 'assistant_text', ?)").run(later, JSON.stringify({ text: STOP_WORDS }));
      ev("session_status", { from: "running", to: "completed", reason: "result_success" }, later);
      expect(settleEscalationCards(store, clock)).toEqual([]);
      const r = escalateRunQuestion(store, managerSession(), { session_id: later, ground: "cannot_answer", reason: "the answer cap is reached", recommendation: "Edit line 46 only", evidence }, clock);
      expect(r).toMatchObject({ ok: true, card_created: true });
      const newer = (r as unknown as { approval_id: number }).approval_id;
      expect(settleEscalationCards(store, clock)).toEqual([{ approval_id: card, outcome: "withdrawn" }]);
      expect(store.prepare<[], string>("SELECT json_extract(payload_json, '$.why') FROM events WHERE kind = 'manager_escalation_settled'").pluck().get()).toBe(`superseded: card #${newer}`);
      expect(getApproval(store, newer)).toMatchObject({ status: "pending" });
    });

    it("Approve after a no-news session still sends the recommendation as the owner's reply", () => {
      const { card } = stopped();
      const { queue } = laterSession(`lw-coordinator-wake:${laneRun()}:77`, { coordinator_wake: laneRun() });
      ev("coordinator_wake", { lane_run: laneRun(), parent_run_id: RUN, checkout, keys: [WAVE_KEY], queue_id: queue, joined: false });
      startSession(queue);
      decideApproval(store, { id: card, decision: "once", by: "owner" }, clock);
      expect(settleEscalationCards(store, clock)).toEqual([{ approval_id: card, outcome: "replied" }]);
    });
  });
});
