// D160: the kernel records why it started each session, and `GET /budget/usage` reports where the tokens went.
//
// Live case (the owner's studio.db, read read-only, the 7 days to 2026-12-19): `lw-manager` used 138M tokens over 385
// sessions. Split by `cwd` only: 132 coordinator sessions in the checkout (125M) and 253 Manager checks in its memory dir
// (12.8M). On 2026-12-19 `coordinator_wake` key `state L7 stalled` fired 33 times (26 lane_watch, 7 watchdog); from
// 17:01 to 17:12Z each wake (queue 15892, `lw-coordinator-wake:3:50` → session 918) was followed by a stop judge
// (`lw-manager-stop:918` → session 919). Nothing on the row said which was which.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agentSettingsPath } from "../src/agents/index.js";
import { AUTOMATE_RUN_KEY, handleAutomateRun } from "../src/automate/launch.js";
import { localDay } from "../src/budget/internal.js";
import { startReasonWindow } from "../src/gui/budget-audit.js";
import { openLaneRuns } from "../src/loomwright/lane-watch.js";
import type { LaneRunRow } from "../src/loomwright/lane-watch.js";
import { requestWake } from "../src/loomwright/wake-supervisor.js";
import { EventLoop, enqueueEvent } from "../src/loop/index.js";
import type { EventSessions } from "../src/loop/types.js";
import { SessionManager } from "../src/sessions/manager.js";
import type { SessionHandle, SessionRow, StartSessionParams } from "../src/sessions/index.js";
import { OVERHEAD_START_REASONS, START_REASON_KINDS, brainStartReason, readStartReason, storedStartReason } from "../src/sessions/start-reason.js";
import { Store } from "../src/store/index.js";
import { makeCheckout } from "./fixtures/loomwright-run-files/harness.js";
import { fakeSessions, makePluginDir, startParams, stubProvider } from "./session-fakes.js";

const RUN = "automate-2026-12-17-202218";
const CALLER = { id: 210, agent: "mason", playbook: 5, playbook_version: 2, task_id: null, model: "claude-sonnet-5-5", status: "completed" } as const;

let tmp: string;
let store: Store;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-d160-"));
  store = new Store({ dataDir: join(tmp, "data") });
});

afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe("the start reason (D160)", () => {
  it("lists every kind once, with wakes, Manager checks and messages as overhead", () => {
    expect(START_REASON_KINDS).toEqual(["owner_chat", "playbook_trigger", "run_work", "coordinator_wake", "manager_check", "message", "owner_help", "owner_ask", "other"]);
    expect(OVERHEAD_START_REASONS).toEqual(["coordinator_wake", "manager_check", "message"]);
  });

  it("stores an absent reason as other, and refuses a malformed one", () => {
    expect(storedStartReason(undefined)).toEqual({ kind: "other", detail_json: null });
    expect(storedStartReason({ kind: "coordinator_wake", detail: { keys: ["state L7 stalled"], owners: ["lane_watch"], lane_run: 3 } })).toEqual({
      kind: "coordinator_wake",
      detail_json: JSON.stringify({ keys: ["state L7 stalled"], owners: ["lane_watch"], lane_run: 3 }),
    });
    expect(() => storedStartReason({ kind: "wake" })).toThrow(/startReason.kind/);
    expect(() => storedStartReason({ kind: "other", detail: { "Bad Key": 1 } })).toThrow(/lower-case/);
    expect(() => storedStartReason({ kind: "other", detail: { nested: { a: 1 } } })).toThrow(/must be a string/);
    expect(() => storedStartReason("owner_chat")).toThrow(/must be an object/);
  });

  it("clips untrusted text so a reason can't grow the row", () => {
    const stored = storedStartReason({ kind: "other", detail: { ref: "x".repeat(5_000), keys: Array.from({ length: 50 }, (_, i) => `k${i}`) } });
    const detail = JSON.parse(stored.detail_json as string) as { ref: string; keys: string[] };
    expect(detail.ref).toHaveLength(300);
    expect(detail.keys).toHaveLength(20);
  });

  it("reads a row from before migration 45 as unknown, and a damaged detail as none", () => {
    expect(readStartReason(null, null)).toEqual({ kind: "unknown", detail: null });
    expect(readStartReason("nonsense", "{")).toEqual({ kind: "unknown", detail: null });
    expect(readStartReason("manager_check", '{"judge":"stop"}')).toEqual({ kind: "manager_check", detail: { judge: "stop" } });
  });

  it("classifies a brain message by its kernel-written ref and its source", () => {
    const of = (sourceRef: string | null, source: string, managerWake = false) => brainStartReason({ sourceRef, source, managerWake, agent: "lw-manager" });
    // The live pair: session 919 was the stop judge of coordinator 918.
    expect(of("lw-manager-stop:918", "message", true)).toEqual({ kind: "manager_check", detail: { judge: "stop", ref: "lw-manager-stop", of_session: 918 } });
    expect(of("lw-manager-lane:3:L7:q1", "message", true)).toEqual({ kind: "manager_check", detail: { judge: "wake", ref: "lw-manager-lane" } });
    expect(of("lw-manager-reply:918", "message")).toEqual({ kind: "manager_check", detail: { judge: "wake", ref: "lw-manager-reply" } });
    expect(of(null, "agent:mason")).toEqual({ kind: "message", detail: { from: "mason" } });
    expect(of(null, "trigger:7")).toEqual({ kind: "playbook_trigger", detail: { trigger: "7" } });
    expect(of("approval:92", "approval:92")).toEqual({ kind: "owner_chat", detail: { via: "approval", approval: "92" } });
    expect(of(null, "ask")).toEqual({ kind: "owner_chat", detail: { via: "cli" } });
    expect(of(null, "message")).toEqual({ kind: "owner_chat", detail: { via: "chat" } });
    expect(of("lw-machine-watch:12", "message")).toEqual({ kind: "other", detail: { ref: "lw-machine-watch" } });
  });
});

describe("the session manager writes the reason on the row it creates (D160)", () => {
  function manager(): SessionManager {
    return new SessionManager({ store, authProvider: stubProvider(), loomwrightPath: makePluginDir(tmp), stopGraceMs: 10, baseEnv: { PATH: "/usr/bin" } }, fakeSessions().deps);
  }
  const rowOf = (id: number) => store.prepare<[number], { start_reason: string | null; start_detail_json: string | null }>("SELECT start_reason, start_detail_json FROM sessions WHERE id = ?").get(id);

  it("in the insert, with its detail", async () => {
    const h = await manager().startSession(startParams(tmp, { startReason: { kind: "manager_check", detail: { judge: "stop", of_session: 918 } } }));
    expect(rowOf(h.id)).toEqual({ start_reason: "manager_check", start_detail_json: '{"judge":"stop","of_session":918}' });
  });

  it("as other when the caller names none", async () => {
    const h = await manager().startSession(startParams(tmp));
    expect(rowOf(h.id)).toEqual({ start_reason: "other", start_detail_json: null });
  });

  it("refuses a malformed reason before any row", async () => {
    await expect(manager().startSession(startParams(tmp, { startReason: { kind: "nope" } as never }))).rejects.toMatchObject({ code: "invalid_params" });
    expect(store.prepare("SELECT COUNT(*) FROM sessions").pluck().get()).toBe(0);
  });
});

describe("a coordinator wake's session names the wake (D160)", () => {
  let checkout: string;
  let run: LaneRunRow;

  beforeEach(() => {
    checkout = makeCheckout(tmp, "loomwright");
    const dataDir = join(tmp, "data");
    const file = agentSettingsPath(dataDir, "mason");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ model: "claude-sonnet-5-5", permission_mode: "default", tool_policy: { allowedTools: ["Read"], allowedBashPrefixes: [] }, connectors: { github: "write" }, workspaces: [checkout] }));
    store.prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES ('mason', 'Mason', 'crab', 'crew-teal', 'active', 'owner', '{}')").run();
    store.prepare("INSERT INTO playbooks (id, slug, name, owning_agent, intent, version, mode, merge_requirement, status) VALUES (5, 'pb5', 'pb5', 'mason', 'Hand tickets over', 2, 'live', 'none', 'enabled')").run();
    const dir = join(checkout, ".supervisor", "automate");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${RUN}.md`), `# Automate Run: ${RUN} — all open backlog items (parallel 5)\n## Status: running\n## Run Config\n- mode: safe | limit: 43\n- parallel: 5\n## Current\n- item: null | status: null | pr: null | branch: null\n- pause_reason: null\n`);
    const launch = { repo: "o/r", backlog: join(checkout, ".supervisor", "requirements", "_BACKLOG.md"), checkout, playbook: 5, playbook_version: 2, task: null, source_session: CALLER.id, flags: { limit: 43, parallel: 5 } };
    const q = enqueueEvent(store, { kind: "message", payload: { agent: "mason", [AUTOMATE_RUN_KEY]: launch } }).id;
    store.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(q);
    store.prepare("INSERT INTO sessions (id, agent, status, cwd) VALUES (916, 'mason', 'completed', ?)").run(checkout);
    store.prepare("INSERT INTO sessions (id, agent, status, cwd) VALUES (?, 'mason', 'completed', ?)").run(CALLER.id, checkout);
    store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: 916 }));
    store.prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, 916, 'mason', 'x', ?)").run(checkout, RUN, new Date().toISOString());
    run = openLaneRuns(store)[0] as LaneRunRow;
  });

  it("with its keys and every owner that asked for it, the lane watch and the watchdog that joined it", async () => {
    const now = new Date();
    store.transaction(() => {
      expect(requestWake(store, run, { owner: "lane_watch", keys: ["state L7 stalled"], reasons: ["L7 reads stalled"], now })).toMatchObject({ woke: true });
      expect(requestWake(store, run, { owner: "watchdog", transition: "wait 140932", reasons: ["nothing acted on L7 (stalled) for 20 min"], now })).toMatchObject({ woke: false, why: "joined" });
    });
    const starts: StartSessionParams[] = [];
    const sessions: EventSessions = {
      async startSession(params) {
        starts.push(params);
        return { id: 918 } as unknown as SessionHandle;
      },
      resumeSession: () => Promise.reject(new Error("unexpected resume")),
      getSession: (id) => (id === CALLER.id ? ({ ...CALLER } as unknown as SessionRow) : undefined),
      runAuthProviderId: "cli-login",
    };
    await new EventLoop({ store, handlers: { message: handleAutomateRun }, sessions }).tick();
    expect(starts).toHaveLength(1);
    expect(starts[0]?.startReason).toEqual({ kind: "coordinator_wake", detail: { lane_run: run.id, run_id: RUN, keys: ["state L7 stalled"], owners: ["lane_watch", "watchdog"] } });
  });

  it("an owner's Resume of the same run is run work, not a wake", async () => {
    const resume = { kind: "resume", run_id: RUN, repo: "o/r", checkout, playbook: 5, playbook_version: 2, task: null, source_session: CALLER.id };
    enqueueEvent(store, { kind: "message", payload: { agent: "mason", [AUTOMATE_RUN_KEY]: resume } });
    const starts: StartSessionParams[] = [];
    const sessions: EventSessions = {
      async startSession(params) {
        starts.push(params);
        return { id: 918 } as unknown as SessionHandle;
      },
      resumeSession: () => Promise.reject(new Error("unexpected resume")),
      getSession: (id) => (id === CALLER.id ? ({ ...CALLER } as unknown as SessionRow) : undefined),
      runAuthProviderId: "cli-login",
    };
    await new EventLoop({ store, handlers: { message: handleAutomateRun }, sessions }).tick();
    expect(starts[0]?.startReason).toEqual({ kind: "run_work", detail: { run_kind: "resume", run_id: RUN } });
  });
});

describe("where the tokens went (D160)", () => {
  function session(id: number, reason: string | null): void {
    store.prepare("INSERT INTO sessions (id, agent, status, start_reason) VALUES (?, 'lw-manager', 'completed', ?)").run(id, reason);
  }
  function spend(session: number | null, day: string, tokens: number, cost: number | null): void {
    store.prepare("INSERT INTO budget (day, session_id, agent, model, input_tokens, cost_usd) VALUES (?, ?, 'lw-manager', 'm', ?, ?)").run(day, session, tokens, cost);
  }

  it("sums counted tokens by reason, overhead apart, with an unknown row for old sessions", () => {
    const today = localDay(new Date());
    session(1, "run_work");
    session(2, "coordinator_wake");
    session(3, "coordinator_wake");
    session(4, "manager_check");
    session(5, null);
    spend(1, today, 1_000, 1);
    spend(2, today, 900_000, 4.5);
    spend(3, today, 951_000, 4.75);
    spend(4, today, 50_000, 0.25);
    spend(5, today, 7, null);
    spend(null, today, 3, null);
    spend(2, "2000-01-01", 1_000_000_000, 1);
    const w = startReasonWindow(store, today, today);
    expect(w.rows).toEqual([
      { reason: "run_work", overhead: false, sessions: 1, counted_tokens: 1_000, cache_read_tokens: 0, cost_estimate_usd: 1 },
      { reason: "coordinator_wake", overhead: true, sessions: 2, counted_tokens: 1_851_000, cache_read_tokens: 0, cost_estimate_usd: 9.25 },
      { reason: "manager_check", overhead: true, sessions: 1, counted_tokens: 50_000, cache_read_tokens: 0, cost_estimate_usd: 0.25 },
      { reason: "unknown", overhead: false, sessions: 1, counted_tokens: 10, cache_read_tokens: 0, cost_estimate_usd: null },
    ]);
    expect(w.overhead_tokens).toBe(1_901_000);
    expect(w.counted_tokens).toBe(1_902_010);
  });

  /** A lane build: a budget row session `id` recorded, named by one `lane_usage` row per entry of `claude`. */
  function laneBuild(id: number, day: string, tokens: number, cost: number | null, claude: readonly string[]): void {
    spend(id, day, tokens, cost);
    const budget = store.prepare<[], number>("SELECT MAX(id) FROM budget").pluck().get() as number;
    claude.forEach((c, i) =>
      store.prepare("INSERT INTO lane_usage (key, lane_run, lane, source, claude_session, model, counted_tokens, budget_id, recorded_at) VALUES (?, 3, 'L1', 'phase:supervisor', ?, 'm', ?, ?, ?)").run(`k${budget}-${i}`, c, tokens, budget, new Date().toISOString()),
    );
  }

  it("D189: a lane build is work in its own row, whichever session recorded it, counted once however many lane rows name it", () => {
    const today = localDay(new Date());
    session(1, "run_work");
    session(2, "coordinator_wake");
    session(3, "coordinator_wake");
    spend(1, today, 1_000, 1);
    laneBuild(1, today, 500_000, 5, ["c-1"]);
    spend(2, today, 60_000, 0.5);
    laneBuild(2, today, 4_000_000, 40, ["c-2", "c-2"]);
    laneBuild(2, today, 1_000_000, null, ["c-2"]);
    // This one recorded only lane builds in the window: it is no coordinator session of its own here.
    laneBuild(3, today, 2_000_000, 20, ["c-3"]);
    laneBuild(3, "2000-01-01", 1_000_000_000, 1, ["c-4"]);
    const w = startReasonWindow(store, today, today);
    expect(w.rows).toEqual([
      { reason: "run_work", overhead: false, sessions: 1, counted_tokens: 1_000, cache_read_tokens: 0, cost_estimate_usd: 1 },
      { reason: "lane_builds", overhead: false, sessions: 3, counted_tokens: 7_500_000, cache_read_tokens: 0, cost_estimate_usd: 65 },
      { reason: "coordinator_wake", overhead: true, sessions: 1, counted_tokens: 60_000, cache_read_tokens: 0, cost_estimate_usd: 0.5 },
    ]);
    expect(w.overhead_tokens).toBe(60_000);
    // The window's total is still every budget row's, so the day never shrinks.
    expect(w.counted_tokens).toBe(store.prepare("SELECT SUM(counted_tokens) FROM budget WHERE day = ?").pluck().get(today));
  });

  it("D189: lane_builds is a row of the page only, never a start reason a session can store", () => {
    expect(START_REASON_KINDS).not.toContain("lane_builds");
    expect(() => storedStartReason({ kind: "lane_builds" })).toThrow(/startReason.kind/);
  });
});
