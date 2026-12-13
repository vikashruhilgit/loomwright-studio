// lq1 (D55): the kernel queues `/automate` runs on `event_queue`: one run per checkout, first-in, owner-reordered,
// never preempted, up to the owner's limit of runs at once (unset: one at a time). A parked run blocks only its
// checkout; Pause all and a budget refusal park a queued run in place, keeping its position; a restart keeps the
// order; and only the owner's routes change the order, the limit or the queue (no session request, no tool).
//
// Driven through the real `EventLoop` and `handleAutomateRun` with a recording `EventSessions` whose started sessions
// are live rows at once, as the session manager's are. Never the SDK, a model, a network or a real Loomwright.
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agentSettingsPath } from "../src/agents/index.js";
import { startApiServer } from "../src/api/server.js";
import type { ApiServer } from "../src/api/server.js";
import { AUTOMATE_RUN_KEY, handleAutomateRun } from "../src/automate/launch.js";
import type { AutomateRunPayload } from "../src/automate/launch.js";
import {
  DEQUEUED_BY_OWNER,
  RUN_LIMIT_FILE,
  checkoutBusy,
  isRunQueueWrite,
  liveRunSessions,
  moveQueuedRun,
  queuedRuns,
  readRunLimit,
  runQueueView,
  wakeQueuedRuns,
  writeRunLimit,
} from "../src/automate/run-queue.js";
import { SESSION_MARKER_HEADER } from "../src/console/away.js";
import { releasePause } from "../src/console/pause.js";
import { PHASE1_RESERVED, SHIPPED_CONTRIBUTIONS, mergeContributions } from "../src/features/index.js";
import { EventLoop, enqueueEvent, getQueueRow, getWorkStep } from "../src/loop/index.js";
import type { EventSessions } from "../src/loop/types.js";
import { AdmissionRefusedError } from "../src/sessions/index.js";
import type { SessionHandle, SessionRow, StartSessionParams } from "../src/sessions/index.js";
import { Store } from "../src/store/index.js";
import { installRunFiles, makeCheckout, writeRunLock } from "./fixtures/loomwright-run-files/harness.js";
import { runSessionLive } from "../src/gui/paused-runs.js";
import { events } from "./loop-helpers.js";

const MODEL = "claude-opus-4-1";
const CALLER = { id: 41, agent: "mason", playbook: 5, playbook_version: 2, task_id: 7, model: MODEL, status: "running" } as const;
const TOKEN = "t".repeat(43);

let tmp: string;
const stores: Store[] = [];
const apis: ApiServer[] = [];

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-run-queue-"));
});

afterEach(async () => {
  for (const a of apis.splice(0)) await a.close();
  for (const s of stores.splice(0)) s.close();
  rmSync(tmp, { recursive: true, force: true });
});

interface Env {
  readonly store: Store;
  readonly dataDir: string;
  /** Two checkouts of two repos, both mason's workspaces. */
  readonly x: string;
  readonly y: string;
  readonly starts: StartSessionParams[];
  readonly loop: EventLoop;
  /** Each `startSession` throws a new error from this (an admission refusal) while it is set. */
  refuse: (() => Error) | undefined;
  queue(checkout: string): number;
  /** End session `id` (its row reads completed). */
  end(id: number): void;
  /** The queue's recheck, now (instead of waiting `RUN_QUEUE_RECHECK_MS`). */
  recheck(): void;
  stepOf(id: number): unknown;
  startedIn(): string[];
}

function env(dataDir = join(tmp, "data")): Env {
  const store = new Store({ dataDir });
  stores.push(store);
  const x = makeCheckout(tmp, "x", "https://github.com/o/x.git");
  const y = makeCheckout(tmp, "y", "https://github.com/o/y.git");
  const file = agentSettingsPath(dataDir, "mason");
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, JSON.stringify({ model: "claude-sonnet-4-5", permission_mode: "default", tool_policy: { allowedTools: ["Read"], allowedBashPrefixes: [] }, connectors: { github: "write" }, workspaces: [x, y] }));
  store.prepare("INSERT OR IGNORE INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES ('mason', 'Mason', 'crab', 'crew-teal', 'active', 'owner', '{}')").run();
  store
    .prepare("INSERT OR IGNORE INTO playbooks (id, slug, name, owning_agent, intent, version, mode, merge_requirement, status) VALUES (5, 'pb5', 'pb5', 'mason', 'Hand tickets over', 2, 'live', 'none', 'enabled')")
    .run();
  store.prepare("INSERT OR IGNORE INTO sessions (id, agent, status, cwd) VALUES (41, 'mason', 'running', NULL)").run();
  const starts: StartSessionParams[] = [];
  const rows = new Map<number, Partial<SessionRow>>([[CALLER.id, { ...CALLER }]]);
  const self: Env = {
    store,
    dataDir,
    x,
    y,
    starts,
    refuse: undefined,
    loop: undefined as unknown as EventLoop,
    queue(checkout) {
      const run: AutomateRunPayload = { repo: checkout === x ? "o/x" : "o/y", checkout, backlog: join(checkout, "_BACKLOG.md"), playbook: 5, playbook_version: 2, task: 7, source_session: CALLER.id };
      return enqueueEvent(store, { kind: "message", payload: { agent: "mason", [AUTOMATE_RUN_KEY]: run } }).id;
    },
    end(id) {
      store.prepare("UPDATE sessions SET status = 'completed' WHERE id = ?").run(id);
      rows.set(id, { ...(rows.get(id) ?? {}), status: "completed" });
    },
    recheck() {
      wakeQueuedRuns(store, new Date());
      store.prepare("UPDATE event_queue SET not_before = NULL WHERE status = 'pending'").run();
    },
    stepOf: (id) => getWorkStep(store, `event:${id}:automate-run`)?.result,
    startedIn: () => starts.map((s) => (s.cwd === x ? "x" : "y")),
  };
  const sessions: EventSessions = {
    async startSession(params) {
      if (self.refuse !== undefined) throw self.refuse();
      starts.push(params);
      const id = 100 + starts.length;
      // As the session manager does: the started session is a live row at once.
      store.prepare("INSERT INTO sessions (id, agent, status, cwd) VALUES (?, ?, 'running', ?)").run(id, params.agent, params.cwd ?? null);
      rows.set(id, { id, agent: params.agent, status: "running", cwd: params.cwd ?? null });
      return { id } as unknown as SessionHandle;
    },
    resumeSession: () => Promise.reject(new Error("unexpected resume")),
    getSession: (id) => rows.get(id) as SessionRow | undefined,
  };
  (self as { loop: EventLoop }).loop = new EventLoop({ store, handlers: { message: handleAutomateRun }, sessions });
  return self;
}

const setLimit = (e: Env, n: number | null): void => {
  writeRunLimit(e.store, n, new Date());
};

describe("one run per checkout, first-in (lq1)", () => {
  it("a busy checkout queues the run instead of skipping it, and the queued runs start one by one in enqueue order as the checkout frees", async () => {
    const e = env();
    const a = e.queue(e.x);
    const b = e.queue(e.x);
    const c = e.queue(e.x);
    await e.loop.tick();
    expect(e.stepOf(a)).toEqual({ session_id: 101 });
    expect(e.stepOf(b)).toBeUndefined();
    expect(getQueueRow(e.store, b)?.last_error).toBe("run_queued: run_session_live: session 101");
    expect(getQueueRow(e.store, c)?.last_error).toBe("run_queued: run_session_live: session 101");
    expect(queuedRuns(e.store).map((q) => q.queue_id)).toEqual([b, c]);
    e.end(101);
    e.recheck();
    await e.loop.tick();
    expect(e.stepOf(b)).toEqual({ session_id: 102 });
    expect(e.stepOf(c)).toBeUndefined();
    e.end(102);
    e.recheck();
    await e.loop.tick();
    expect(e.stepOf(c)).toEqual({ session_id: 103 });
    // Each waiting run was recorded queued once, however often it was asked again.
    for (const id of [b, c]) expect(events(e.store, "event_parked").filter((p) => p.payload["queue_id"] === id)).toHaveLength(1);
  });

  it("a later run in a free checkout still waits behind an earlier one queued there", async () => {
    const e = env();
    installRunFiles(e.x, "live");
    const a = e.queue(e.x);
    await e.loop.tick();
    expect(getQueueRow(e.store, a)?.last_error).toMatch(/^run_queued: run_live: /);
    rmSync(join(e.x, ".supervisor", "automate"), { recursive: true });
    // `b` is handled before `a` is asked again: it must not jump the queue.
    const b = e.queue(e.x);
    await e.loop.tick();
    expect(e.starts).toEqual([]);
    expect(getQueueRow(e.store, b)?.last_error).toBe(`run_queued: behind queued run ${a} in this checkout`);
    e.recheck();
    await e.loop.tick();
    expect(e.stepOf(a)).toEqual({ session_id: 101 });
  });
});

describe("the owner's limit of runs at once (lq1)", () => {
  it("unset: one run at a time across checkouts, and every read says unset", async () => {
    const e = env();
    expect(readRunLimit(e.dataDir)).toEqual({ state: "unset", runs_at_once: null, effective: 1 });
    expect(runQueueView(e.store).limit).toEqual({ state: "unset", runs_at_once: null, effective: 1 });
    const a = e.queue(e.x);
    const b = e.queue(e.y);
    await e.loop.tick();
    expect(e.startedIn()).toEqual(["x"]);
    expect(getQueueRow(e.store, b)?.last_error).toBe("run_queued: run limit reached: 1 of 1 run at once (limit unset: one at a time)");
    e.end(101);
    e.recheck();
    await e.loop.tick();
    expect(e.startedIn()).toEqual(["x", "y"]);
    expect(e.stepOf(a)).toEqual({ session_id: 101 });
    expect(e.stepOf(b)).toEqual({ session_id: 102 });
  });

  // D87 gap 1 (live, 2026-12-12/13): coordinator session 524, interrupted by a kernel restart (`kernel_shutdown`), held
  // the one-run limit for 7 hours, so studio-sandbox's resume (queue row 14033) waited `run limit reached: 1 of 1`, and
  // the Queue tab offered no Resume for its own run. An interrupted session runs nothing: it holds no slot.
  it("a run session a kernel restart interrupted holds no run slot, keeps no checkout busy, and hides no Resume", async () => {
    const e = env();
    e.queue(e.x);
    await e.loop.tick();
    expect(e.startedIn()).toEqual(["x"]);
    e.store.prepare("UPDATE sessions SET status = 'interrupted' WHERE id = 101").run();
    expect(liveRunSessions(e.store)).toEqual([]);
    expect(checkoutBusy(e.store, e.x, { kind: "backlog" })).toBeUndefined();
    expect(runSessionLive(e.store, "mason", e.x)).toBe(false);
    const b = e.queue(e.y);
    await e.loop.tick();
    expect(e.startedIn()).toEqual(["x", "y"]);
    expect(e.stepOf(b)).toEqual({ session_id: 102 });
    // `orphaned` may still run (its group was not proven gone): it still counts, failing toward the limit.
    e.store.prepare("UPDATE sessions SET status = 'orphaned' WHERE id = 101").run();
    expect(liveRunSessions(e.store).map((s) => s.id)).toEqual([101, 102]);
    expect(runSessionLive(e.store, "mason", e.x)).toBe(true);
  });

  it("set to 2: two checkouts start side by side, a second run in one of them still waits for it", async () => {
    const e = env();
    setLimit(e, 2);
    expect(readRunLimit(e.dataDir)).toEqual({ state: "set", runs_at_once: 2, effective: 2 });
    expect(JSON.parse(readFileSync(join(e.dataDir, RUN_LIMIT_FILE), "utf8"))).toEqual({ runs_at_once: 2 });
    e.queue(e.x);
    const again = e.queue(e.x);
    e.queue(e.y);
    await e.loop.tick();
    expect(e.startedIn().sort()).toEqual(["x", "y"]);
    expect(getQueueRow(e.store, again)?.last_error).toBe("run_queued: run_session_live: session 101");
    // Back to unset: the file is removed and one at a time applies again.
    setLimit(e, null);
    expect(readRunLimit(e.dataDir).state).toBe("unset");
    expect(events(e.store, "automate_run_limit_set").map((p) => p.payload["runs_at_once"])).toEqual([2, null]);
  });

  it("a hand-edited limit that is not a setting reads invalid and starts one at a time", () => {
    const e = env();
    mkdirSync(join(e.dataDir, "config"), { recursive: true });
    writeFileSync(join(e.dataDir, RUN_LIMIT_FILE), JSON.stringify({ runs_at_once: 0 }));
    expect(readRunLimit(e.dataDir)).toMatchObject({ state: "invalid", effective: 1 });
    expect(() => writeRunLimit(e.store, 33, new Date())).toThrow(RangeError);
  });
});

describe("the owner's order (lq1)", () => {
  it("moves a queued run to any position or next; the moved order is what starts, and a run queued later still sorts last", async () => {
    const e = env();
    const first = e.queue(e.x);
    await e.loop.tick();
    expect(e.stepOf(first)).toEqual({ session_id: 101 });
    const a = e.queue(e.x);
    const b = e.queue(e.x);
    const c = e.queue(e.x);
    await e.loop.tick();
    expect(queuedRuns(e.store).map((q) => q.queue_id)).toEqual([a, b, c]);
    // Run next.
    const moved = moveQueuedRun(e.store, c, 1, new Date());
    expect(moved.ok).toBe(true);
    expect(queuedRuns(e.store).map((q) => q.queue_id)).toEqual([c, a, b]);
    // Any position.
    moveQueuedRun(e.store, a, 3, new Date());
    expect(queuedRuns(e.store).map((q) => q.queue_id)).toEqual([c, b, a]);
    const d = e.queue(e.x);
    expect(queuedRuns(e.store).map((q) => q.queue_id)).toEqual([c, b, a, d]);
    expect(runQueueView(e.store).queued.map((q) => [q.queue_id, q.position])).toEqual([[c, 1], [b, 2], [a, 3], [d, 4]]);
    expect(events(e.store, "automate_run_moved").map((p) => p.payload)).toEqual([
      { queue_id: c, from: 3, to: 1 },
      { queue_id: a, from: 2, to: 3 },
    ]);
    // Never preempt: the move started, stopped or paused nothing; the running run still runs.
    expect(e.starts).toHaveLength(1);
    expect(e.store.prepare("SELECT status FROM sessions WHERE id = 101").pluck().get()).toBe("running");
    // When the checkout frees, the owner's first starts.
    e.end(101);
    e.recheck();
    await e.loop.tick();
    expect(e.stepOf(c)).toEqual({ session_id: 102 });
    expect(e.stepOf(b)).toBeUndefined();
    // A bad position or a run that is not queued changes nothing.
    expect(moveQueuedRun(e.store, b, 9, new Date())).toMatchObject({ ok: false, error: "invalid_position" });
    expect(moveQueuedRun(e.store, c, 1, new Date())).toMatchObject({ ok: false, error: "not_queued" });
  });

  it("a restart keeps every queued run and its position", async () => {
    const e = env();
    e.queue(e.x);
    await e.loop.tick();
    const a = e.queue(e.x);
    const b = e.queue(e.x);
    await e.loop.tick();
    moveQueuedRun(e.store, b, 1, new Date());
    const dataDir = e.dataDir;
    e.store.close();
    stores.splice(stores.indexOf(e.store), 1);
    const reopened = new Store({ dataDir });
    stores.push(reopened);
    expect(queuedRuns(reopened).map((q) => q.queue_id)).toEqual([b, a]);
  });

  it("removing a queued run marks its event done dequeued_by_owner and starts nothing; nothing else removes one", async () => {
    const e = env();
    e.queue(e.x);
    await e.loop.tick();
    const a = e.queue(e.x);
    await e.loop.tick();
    const removed = runQueueRoutes(e, "POST", `/automate/run-queue/${a}/remove`, {});
    expect((await removed).status).toBe(200);
    expect(getQueueRow(e.store, a)).toMatchObject({ status: "done", last_error: DEQUEUED_BY_OWNER });
    expect(events(e.store, "automate_run_dequeued").map((p) => p.payload)).toEqual([{ queue_id: a, reason: DEQUEUED_BY_OWNER, agent: "mason", kind: "backlog", checkout: e.x }]);
    e.end(101);
    e.recheck();
    await e.loop.tick();
    expect(e.starts).toHaveLength(1);
    expect((await runQueueRoutes(e, "POST", `/automate/run-queue/${a}/remove`, {})).status).toBe(404);
  });
});

describe("a parked run, Pause all and budgets (lq1)", () => {
  it("a parked run that holds the run lock blocks only its own checkout, and the read names it; one that released the lock blocks nothing", async () => {
    const e = env();
    setLimit(e, 2);
    installRunFiles(e.x, "parked");
    writeRunLock(e.x, process.pid);
    const a = e.queue(e.x);
    const b = e.queue(e.y);
    await e.loop.tick();
    expect(e.startedIn()).toEqual(["y"]);
    expect(getQueueRow(e.store, a)?.last_error).toMatch(/^run_queued: run_parked: /);
    const view = runQueueView(e.store);
    const x = view.checkouts.find((c) => c.checkout === e.x);
    expect(x?.busy).toMatch(/^run_parked: /);
    expect(x?.blocked_by.length).toBeGreaterThan(0);
    expect(view.queued.map((q) => [q.queue_id, q.source])).toEqual([[a, "playbook"]]);
    expect(e.stepOf(b)).toEqual({ session_id: 101 });
    // The parked run releases the lock (an awaiting_merge park does): it no longer holds the checkout, and the queued run starts.
    rmSync(join(e.x, ".supervisor", "run.lock"), { recursive: true });
    expect(runQueueView(e.store).checkouts.find((c) => c.checkout === e.x)?.blocked_by).toEqual([]);
    e.recheck();
    await e.loop.tick();
    expect(e.stepOf(a)).toEqual({ session_id: 102 });
  });

  it("a held run lock with a live holder blocks its checkout the same way, and never by --force-unlock", async () => {
    const e = env();
    writeRunLock(e.x, process.pid);
    const a = e.queue(e.x);
    await e.loop.tick();
    expect(e.starts).toEqual([]);
    expect(getQueueRow(e.store, a)?.last_error).toBe("run_queued: run_live: run lock held");
    expect(readdirSync(join(e.x, ".supervisor"))).toContain("run.lock");
  });

  it("Pause all parks a queued run in place (the admission refusal); after the release the queue starts in its order", async () => {
    const e = env();
    const a = e.queue(e.x);
    const b = e.queue(e.y);
    e.refuse = () => new AdmissionRefusedError("paused", null, "paused: the owner paused everything");
    await e.loop.tick();
    expect(e.starts).toEqual([]);
    expect(getQueueRow(e.store, a)?.last_error).toMatch(/^paused/);
    // An admission park does not hold another checkout's run, but `b` is refused by the same pause.
    expect(getQueueRow(e.store, b)?.last_error).toMatch(/^paused/);
    e.refuse = undefined;
    releasePause(e.store, new Date().toISOString(), "api");
    await e.loop.tick();
    // Limit unset: `a`, first in, starts; `b` waits for the limit.
    expect(e.startedIn()).toEqual(["x"]);
    expect(getQueueRow(e.store, b)?.last_error).toMatch(/^run_queued: /);
    expect(queuedRuns(e.store).map((q) => q.queue_id)).toEqual([b]);
  });

  it("a budget refusal parks a run in place, keeping its position, and does not hold another checkout's run behind it", async () => {
    const e = env();
    const a = e.queue(e.x);
    e.refuse = () => new AdmissionRefusedError("agent_daily_limit", new Date(Date.now() + 3_600_000).toISOString(), "agent_daily_limit: mason is at its tokens per day");
    await e.loop.tick();
    expect(getQueueRow(e.store, a)?.last_error).toMatch(/^agent_daily_limit/);
    e.refuse = undefined;
    const b = e.queue(e.y);
    await e.loop.tick();
    expect(e.stepOf(b)).toEqual({ session_id: 101 });
    expect(queuedRuns(e.store).map((q) => [q.queue_id, q.sort])).toEqual([[a, a]]);
  });
});

describe("only the owner orders the queue (lq1, invariant 3)", () => {
  it("the API server refuses every queue write carrying a kernel-started session's marker; a marked read is answered", async () => {
    const e = env();
    e.queue(e.x);
    await e.loop.tick();
    const a = e.queue(e.x);
    await e.loop.tick();
    for (const [method, path, body] of [
      ["PUT", "/automate/run-queue/limit", { runs_at_once: 3 }],
      ["POST", `/automate/run-queue/${a}/move`, { position: 1 }],
      ["POST", `/automate/run-queue/${a}/remove`, {}],
    ] as const) {
      const res = await http(e, method, path, body, { [SESSION_MARKER_HEADER]: "7" });
      expect(res.status, path).toBe(403);
      expect(((await res.json()) as { error: string }).error).toBe("session_refused");
    }
    expect(readRunLimit(e.dataDir).state).toBe("unset");
    expect(getQueueRow(e.store, a)?.status).toBe("pending");
    expect((await http(e, "GET", "/automate/run-queue", undefined, { [SESSION_MARKER_HEADER]: "7" })).status).toBe(200);
    // The owner's own requests are answered.
    expect((await http(e, "PUT", "/automate/run-queue/limit", { runs_at_once: 3 })).status).toBe(200);
    expect(readRunLimit(e.dataDir)).toMatchObject({ state: "set", runs_at_once: 3 });
    expect((await http(e, "PUT", "/automate/run-queue/limit", { runs_at_once: 0 })).status).toBe(400);
    expect((await http(e, "POST", `/automate/run-queue/${a}/move`, { position: "first" })).status).toBe(400);
    expect(isRunQueueWrite("GET", "/automate/run-queue")).toBe(false);
  });

  it("no kernel tool names the queue, and only the owner's route module calls its writes", () => {
    const merged = mergeContributions(SHIPPED_CONTRIBUTIONS, PHASE1_RESERVED);
    for (const tool of merged.tools) expect(tool.name, tool.name).not.toMatch(/queue|run_order|run_limit/);
    const src = join(__dirname, "..", "src");
    const callers: string[] = [];
    const walk = (dir: string): void => {
      for (const name of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, name.name);
        if (name.isDirectory()) walk(path);
        else if (name.name.endsWith(".ts") && /\b(moveQueuedRun|dequeueRun|writeRunLimit)\(/.test(readFileSync(path, "utf8"))) callers.push(path.slice(src.length + 1));
      }
    };
    walk(src);
    expect(callers.sort()).toEqual(["automate/run-queue.ts", "gui/run-queue.ts"]);
  });
});

async function http(e: Env, method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> {
  let api = apis.find((a) => (a as unknown as { __store?: Store }).__store === e.store);
  if (api === undefined) {
    api = await startApiServer({
      store: e.store,
      sessions: { stopAll: async () => [], abandonSession: () => "abandoned" },
      loop: { start: () => {}, stop: async () => {} },
      authProviders: [],
      token: TOKEN,
      routes: mergeContributions(SHIPPED_CONTRIBUTIONS, PHASE1_RESERVED).routes,
    });
    (api as unknown as { __store?: Store }).__store = e.store;
    apis.push(api);
  }
  return fetch(`http://127.0.0.1:${api.port}${path}`, {
    method,
    headers: { Authorization: `Bearer ${TOKEN}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

function runQueueRoutes(e: Env, method: string, path: string, body?: unknown): Promise<Response> {
  return http(e, method, path, body);
}
