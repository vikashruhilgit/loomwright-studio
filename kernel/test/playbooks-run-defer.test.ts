// Phase 8 item 28d: a session that starts nothing can defer its item.
//
//   - `kernel_run_defer(reason, idempotency_key?)`, from a session that is a
//     playbook run with an item, records one `run_deferred` event and answers
//     what the kernel will do; from any other session it is refused by name.
//   - The run of a deferring session that ends `completed` (or `stopped` after
//     its own stop request) ends `deferred`, with the reason and the item's
//     deferral count in its result; the dedupe check ignores it, so the next
//     poll queues the item again (no `poll_item_skipped`), and that poll's
//     `poll_item_queued` carries the count. A plain completed run still
//     dedupes; a deferring session that ended any other way stays `failed`.
//   - The tool is the `automate_tickets` job's, so a charter that holds the
//     job's other tools but not this one is flagged by charter readiness.
//
// A temp store, an injected clock, the fake GitHub client and a stand-in
// `EventSessions` whose sessions end when the test says: never the SDK, a
// model or the network.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { charterReadiness } from "../src/agents/charter-readiness.js";
import { validateCharter } from "../src/agents/index.js";
import { PHASE1_RESERVED, SHIPPED_CONTRIBUTIONS, mergeContributions } from "../src/features/index.js";
import type { ContributedRoute, ContributedRouteRequest } from "../src/features/index.js";
import { playbookHistoryRoutes } from "../src/gui/playbook-history.js";
import { tasksRoutes } from "../src/gui/tasks.js";
import { AUTOMATE_RUNNER_TOOL_NAMES, createAutomateRunnerTools } from "../src/automate/runner.js";
import { brainMessageHandler, defaultWrightSettingsJson, wrightSettingsPath } from "../src/brain/index.js";
import type { LoomwrightSummary } from "../src/brain/index.js";
import { studioGuide } from "../src/brain/guide.js";
import { KERNEL_TOOL_PREFIX, buildToolCatalogue } from "../src/features/catalogue.js";
import { EventLoop } from "../src/loop/loop.js";
import type { EventSessions } from "../src/loop/types.js";
import { createPlaybook } from "../src/playbooks/store.js";
import { PLAYBOOK_RUN_STATUSES } from "../src/playbooks/runs.js";
import { RUN_DEFERRED_EVENT } from "../src/playbooks/deferral.js";
import type { SessionHandle, SessionRow, SessionStatus, StartSessionParams } from "../src/sessions/index.js";
import { Store } from "../src/store/index.js";
import { contributedToolHandler } from "../src/tools/server.js";
import { firePollTriggers } from "../src/triggers/poll.js";
import { FakeGitHubClient } from "./fixtures/github-fake.js";
import type { GitHubPull } from "../src/integrations/types.js";
import { events } from "./loop-helpers.js";

const UNAVAILABLE: LoomwrightSummary = { ok: false, reason: "not_installed (test)" };
const NOW = new Date("2026-12-03T05:00:00.000Z");
const INTERVAL = 300;
const T1 = "2026-12-03T05:05:00.000Z";
const T2 = "2026-12-03T05:10:00.000Z";
const T3 = "2026-12-03T05:15:00.000Z";

let tmp: string;
let store: Store;
const clock = { at: NOW };
const now = (): Date => clock.at;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-run-defer-"));
  store = new Store({ dataDir: join(tmp, "data") });
  clock.at = NOW;
});

afterEach(() => {
  if (store.isOpen) store.close();
  vi.restoreAllMocks();
  rmSync(tmp, { recursive: true, force: true });
});

// ---- Fixtures ------------------------------------------------------------------

/** Wright with a model and the `github` grant, and a connected GitHub connector reaching `o/r`. */
function github(): void {
  const file = wrightSettingsPath(store.dataDir);
  mkdirSync(join(file, ".."), { recursive: true });
  const settings = JSON.parse(defaultWrightSettingsJson()) as Record<string, unknown>;
  writeFileSync(file, `${JSON.stringify({ ...settings, model: "claude-haiku-4-5", connectors: ["github"] }, null, 2)}\n`);
  store.prepare("INSERT INTO connectors (kind, status, reachable_repos_json) VALUES ('github', 'connected', ?)").run(JSON.stringify(["o/r"]));
}

/** An enabled poll playbook of Wright's over `o/r`'s open PRs, keyed by `[playbook.id, item.id]`. */
function pollPlaybook(): { id: number; triggerId: number } {
  const change = createPlaybook(
    store,
    {
      agent: "wright",
      name: "Tickets",
      intent: "Hand the ticket over unless a run is live.",
      trigger: { kind: "poll", spec: JSON.stringify({ source: "github.pulls", repos: ["o/r"], filters: {}, interval_seconds: INTERVAL }) },
      priority: "normal",
      model: "claude-playbook-model-x",
      dedupe_key: ["playbook.id", "item.id"],
    },
    NOW,
  );
  store.prepare("UPDATE playbooks SET status = 'enabled' WHERE id = ?").run(change.playbook.id);
  return { id: change.playbook.id, triggerId: change.trigger?.id as number };
}

function pull(number: number): GitHubPull {
  return {
    number,
    title: `PR ${number}`,
    author: "alice",
    draft: false,
    head_sha: `sha${number}`,
    url: `https://github.com/o/r/pull/${number}`,
    updated_at: "2026-12-03T04:00:00.000Z",
    body: "",
    state: "open",
    base_ref: "main",
    head_ref: `b${number}`,
    labels: [],
  };
}

const client = new FakeGitHubClient({ pulls: { "o/r": [pull(49)] } });

/** A stand-in `EventSessions` whose sessions end only when `end(id, status)` is called. */
interface Stub extends EventSessions {
  readonly starts: StartSessionParams[];
  end(id: number, status: SessionStatus): void;
}

function stubSessions(): Stub {
  const starts: StartSessionParams[] = [];
  const enders = new Map<number, (s: SessionStatus) => void>();
  return {
    starts,
    end(id, status) {
      enders.get(id)?.(status);
    },
    startSession: async (params): Promise<SessionHandle> => {
      starts.push(params);
      const id = Number(
        store
          .prepare("INSERT INTO sessions (agent, status, model, playbook, playbook_version) VALUES (?, 'running', ?, ?, ?)")
          .run(params.agent, params.model, params.playbook ?? null, params.playbookVersion ?? null).lastInsertRowid,
      );
      const done = new Promise<SessionStatus>((resolve) => enders.set(id, resolve));
      return { id, sdkSessionId: `sdk-${id}`, pgid: undefined, done, result: done.then((s) => (s === "completed" ? "All done." : null)) };
    },
    resumeSession: async () => {
      throw new Error("a playbook run never resumes");
    },
    getSession: () => undefined,
  };
}

const handler = () => brainMessageHandler({ now, timeZone: () => "UTC", loomwright: () => UNAVAILABLE });

/** A poll at `at`, then one loop tick that hands its message to the brain. */
async function pollAndTick(at: string, sessions: EventSessions): Promise<void> {
  clock.at = new Date(Date.parse(at) + 1000);
  await firePollTriggers(store, client, clock.at);
  await new EventLoop({ store, handlers: { message: handler() }, sessions }, { now }).tick();
}

interface RunRow {
  id: number;
  status: string;
  session_id: number | null;
  item_ref: string | null;
  result_json: string | null;
}

const runs = (): RunRow[] => store.prepare<[], RunRow>("SELECT id, status, session_id, item_ref, result_json FROM playbook_runs ORDER BY id").all();

const tools = createAutomateRunnerTools();

/** Call `kernel_run_defer` from session `sessionId`, through the tool server's contributed-tool handler. */
async function defer(sessionId: number, args: unknown): Promise<{ isError: boolean; text: string; value?: Record<string, unknown> }> {
  const tool = tools.find((t) => t.name === "kernel_run_defer");
  if (tool === undefined) throw new Error("no kernel_run_defer tool");
  const getSession = (id: number) => store.prepare<[number], SessionRow>("SELECT * FROM sessions WHERE id = ?").get(id);
  const result = await contributedToolHandler(tool, { store, sessions: { stopSession: async () => "stopped", getSession } as never, sessionId, now })(args);
  const text = result.content[0]?.text ?? "";
  return result.isError === true ? { isError: true, text } : { isError: false, text, value: JSON.parse(text) as Record<string, unknown> };
}

async function settledRun(id: number, status: string): Promise<RunRow> {
  let row: RunRow | undefined;
  await vi.waitFor(() => {
    row = runs().find((r) => r.id === id);
    expect(row?.status).toBe(status);
  });
  return row as RunRow;
}

// ---- The tool and the run's ending ---------------------------------------------------

describe("kernel_run_defer: a deferred run is woken again by the next poll", () => {
  it("a session that defers and completes ends its run deferred; the next poll queues the item again (no poll_item_skipped)", async () => {
    github();
    const pb = pollPlaybook();
    const sessions = stubSessions();
    await pollAndTick(T1, sessions);
    expect(sessions.starts).toHaveLength(1);
    const [first] = runs();
    expect(first).toMatchObject({ status: "running", session_id: 1, item_ref: "github:o/r#49" });

    const answer = await defer(1, { reason: "a /automate run is live (run 20261203-0500)", idempotency_key: "defer-1" });
    expect(answer.isError).toBe(false);
    expect(answer.value).toMatchObject({ deferred: true, run_id: first?.id, item: "github:o/r#49", reason: "a /automate run is live (run 20261203-0500)", deferrals: 1 });
    expect(String(answer.value?.note)).toContain("next poll");

    // One event, with the session, the run and the reason.
    const recorded = events(store, RUN_DEFERRED_EVENT);
    expect(recorded).toHaveLength(1);
    expect(recorded[0]).toMatchObject({ actor: "kernel", session_id: 1 });
    expect(recorded[0]?.payload).toEqual({ run_id: first?.id, playbook_id: pb.id, item_ref: "github:o/r#49", reason: "a /automate run is live (run 20261203-0500)", idempotency_key: "defer-1" });

    sessions.end(1, "completed");
    const ended = await settledRun(first?.id as number, "deferred");
    expect(JSON.parse(ended.result_json ?? "null")).toEqual({ reason: "a /automate run is live (run 20261203-0500)", deferrals: 1 });

    // The next poll: the item is queued again (carrying its count), and a new session starts for it.
    await pollAndTick(T2, sessions);
    expect(events(store, "poll_item_skipped")).toEqual([]);
    expect(events(store, "poll_item_queued").map((e) => e.payload)).toEqual([
      { trigger_id: pb.triggerId, playbook_id: pb.id, item_ref: "github:o/r#49", revision: "sha49", queue_id: 1 },
      { trigger_id: pb.triggerId, playbook_id: pb.id, item_ref: "github:o/r#49", revision: "sha49", queue_id: 2, deferrals: 1 },
    ]);
    expect(sessions.starts).toHaveLength(2);
    expect(runs()[1]).toMatchObject({ status: "running", session_id: 2, item_ref: "github:o/r#49" });

    // A second deferral counts 2: the kernel records, it never caps.
    expect((await defer(2, { reason: "still live" })).value).toMatchObject({ deferred: true, deferrals: 2 });
    sessions.end(2, "completed");
    expect(JSON.parse((await settledRun(runs()[1]?.id as number, "deferred")).result_json ?? "null")).toEqual({ reason: "still live", deferrals: 2 });
    await pollAndTick(T3, sessions);
    expect(events(store, "poll_item_queued").at(-1)?.payload).toMatchObject({ deferrals: 2 });
    expect(sessions.starts).toHaveLength(3);
    expect(events(store, "poll_item_skipped")).toEqual([]);
  });

  it("a plain completed run still dedupes: the next poll skips the item (one poll_item_skipped, no session)", async () => {
    github();
    pollPlaybook();
    const sessions = stubSessions();
    await pollAndTick(T1, sessions);
    sessions.end(1, "completed");
    await settledRun(runs()[0]?.id as number, "done");
    await pollAndTick(T2, sessions);
    expect(sessions.starts).toHaveLength(1);
    expect(runs()[1]).toMatchObject({ status: "skipped_duplicate", session_id: null });
    expect(events(store, "poll_item_skipped")).toHaveLength(1);
    expect(events(store, RUN_DEFERRED_EVENT)).toEqual([]);
  });

  it("stopped after its own stop request ends deferred; a deferring session that failed stays failed", async () => {
    github();
    pollPlaybook();
    const sessions = stubSessions();
    await pollAndTick(T1, sessions);
    await defer(1, { reason: "live" });
    store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'stop_requested', 'kernel', 1, '{}')").run(NOW.toISOString());
    sessions.end(1, "stopped");
    await settledRun(runs()[0]?.id as number, "deferred");

    await pollAndTick(T2, sessions);
    expect(sessions.starts).toHaveLength(2);
    await defer(2, { reason: "live" });
    sessions.end(2, "failed");
    const failed = await settledRun(runs()[1]?.id as number, "failed");
    expect(JSON.parse(failed.result_json ?? "null")).toEqual({ error: "session_failed" });
  });

  it("a repeat is one event: the same idempotency_key, or another call, answers the first deferral", async () => {
    github();
    pollPlaybook();
    const sessions = stubSessions();
    await pollAndTick(T1, sessions);
    const a = await defer(1, { reason: "first", idempotency_key: "k" });
    const b = await defer(1, { reason: "second", idempotency_key: "k" });
    const c = await defer(1, { reason: "third" });
    expect(b.value).toEqual(a.value);
    expect(c.value).toMatchObject({ reason: "first", already_deferred: true });
    expect(events(store, RUN_DEFERRED_EVENT)).toHaveLength(1);
  });
});

describe("kernel_run_defer refuses a session that is not a playbook run with an item", () => {
  it("a chat session (no playbook) is refused not_a_playbook_session, and nothing is recorded", async () => {
    store.prepare("INSERT INTO sessions (agent, status) VALUES ('wright', 'running')").run();
    const answer = await defer(1, { reason: "nothing to do" });
    expect(answer.isError).toBe(true);
    expect(answer.text).toMatch(/not_a_playbook_session/);
    expect(events(store, RUN_DEFERRED_EVENT)).toEqual([]);
  });

  it("a playbook session with no fire or run-now run (a dry run, a kernel run session) is refused not_a_playbook_run", async () => {
    github();
    const pb = pollPlaybook();
    store.prepare("INSERT INTO sessions (agent, status, playbook, playbook_version) VALUES ('wright', 'running', ?, 1)").run(pb.id);
    store.prepare("INSERT INTO playbook_runs (playbook, version, kind, status, session_id, started_at) VALUES (?, 1, 'dry_run', 'running', 1, ?)").run(pb.id, NOW.toISOString());
    const answer = await defer(1, { reason: "nothing to do" });
    expect(answer.text).toMatch(/not_a_playbook_run/);
    expect(events(store, RUN_DEFERRED_EVENT)).toEqual([]);
  });

  it("a playbook run that carries no item is refused run_has_no_item", async () => {
    github();
    const pb = pollPlaybook();
    store.prepare("INSERT INTO sessions (agent, status, playbook, playbook_version) VALUES ('wright', 'running', ?, 1)").run(pb.id);
    store.prepare("INSERT INTO playbook_runs (playbook, version, kind, status, session_id, started_at) VALUES (?, 1, 'run_now', 'running', 1, ?)").run(pb.id, NOW.toISOString());
    const answer = await defer(1, { reason: "nothing to do" });
    expect(answer.text).toMatch(/run_has_no_item/);
    expect(events(store, RUN_DEFERRED_EVENT)).toEqual([]);
  });

  it("a run that already ended is refused run_not_running", async () => {
    github();
    const pb = pollPlaybook();
    store.prepare("INSERT INTO sessions (agent, status, playbook, playbook_version) VALUES ('wright', 'completed', ?, 1)").run(pb.id);
    store
      .prepare("INSERT INTO playbook_runs (playbook, version, kind, status, session_id, started_at, item_ref) VALUES (?, 1, 'fire', 'done', 1, ?, 'github:o/r#49')")
      .run(pb.id, NOW.toISOString());
    const answer = await defer(1, { reason: "too late" });
    expect(answer.text).toMatch(/run_not_running/);
  });

  it("an empty or multi-line reason is invalid input", async () => {
    expect((await defer(1, { reason: "" })).text).toMatch(/invalid input/);
    expect((await defer(1, { reason: "two\nlines" })).text).toMatch(/invalid input/);
  });
});

// ---- The job and charter readiness ------------------------------------------------------

describe("kernel_run_defer belongs to automate_tickets and is never granted implicitly", () => {
  it("kernel_automate_state's description and Wright's guide both say to call kernel_run_defer when a run is live", () => {
    const state = tools.find((t) => t.name === "kernel_automate_state");
    expect(state?.description).toMatch(/When it answers live, start nothing and call kernel_run_defer/);
    const guide = studioGuide("wright").replace(/\s+/g, " ");
    expect(guide).toContain("Start nothing while a run is live: call kernel_run_defer(reason) so the next poll wakes the ticket again");
  });

  it("is one of the runner's tools, of the automate_tickets job, with no connector requirement", () => {
    expect(AUTOMATE_RUNNER_TOOL_NAMES).toContain("kernel_run_defer");
    const tool = tools.find((t) => t.name === "kernel_run_defer");
    expect(tool?.job).toBe("automate_tickets");
    expect(tool?.requiresConnector).toBeUndefined();
    expect(PLAYBOOK_RUN_STATUSES).toContain("deferred");
  });

  it("a charter granting automate_tickets' other tools but not kernel_run_defer is flagged missing it, and the fix names it", () => {
    const catalogue = buildToolCatalogue(mergeContributions(SHIPPED_CONTRIBUTIONS, PHASE1_RESERVED).tools);
    const jobTools = catalogue.tools.filter((t) => t.job === "automate_tickets").map((t) => `${KERNEL_TOOL_PREFIX}${t.name}`);
    expect(jobTools).toContain(`${KERNEL_TOOL_PREFIX}kernel_run_defer`);
    const others = jobTools.filter((t) => t !== `${KERNEL_TOOL_PREFIX}kernel_run_defer`);
    const validatedCharter = (allowedTools: readonly string[]) => {
      const r = validateCharter(
        {
          id: "dev",
          display_name: "Dev",
          avatar: { shape: "crab", hue: "crew-teal" },
          persona: "A developer for the owner's sandbox repo.",
          duties: [{ text: "Hand GitHub tickets to /automate.", jobs: ["automate_tickets"], source: "github" }],
          boundaries: ["Never merge a pull request yourself."],
          model: "claude-sonnet-5",
          permission_mode: "default",
          tool_policy: { allowedTools: ["Read", ...allowedTools], allowedBashPrefixes: [], never: [] },
          workspaces: [],
        },
        { dataDir: store.dataDir },
      );
      if (!r.ok) throw new Error(`not valid: ${r.message}`);
      return r.charter;
    };
    const readiness = (allowedTools: readonly string[]) =>
      charterReadiness({ action: "update", charter: validatedCharter(allowedTools), catalogue, grant: { kind: "proposed", connectors: ["github"] }, dataDir: store.dataDir, homeDir: tmp });

    // Without it: duty 1 is flagged, and the fix Wright is told to propose names exactly the missing tool.
    const without = readiness(others);
    expect(without.lines.some((l) => l.startsWith("  flagged: duty 1"))).toBe(true);
    expect(without.agentNote).toContain(`add Hand tickets to /automate to tool_policy.allowedTools (${KERNEL_TOOL_PREFIX}kernel_run_defer)`);
    // With every tool of the job: the duty is covered.
    const withAll = readiness(jobTools);
    expect(withAll.lines.some((l) => l.startsWith("  covered: duty 1"))).toBe(true);
  });
});

// ---- What the owner sees ---------------------------------------------------------------------

describe("Tasks and the run history show a deferred run as deferred, with its reason", () => {
  const get = (routes: readonly ContributedRoute[], path: string, params: Record<string, string>) => {
    const r = routes.find((x) => x.path === path);
    if (r === undefined) throw new Error(`no route ${path}`);
    return r.handler({ params, query: {}, body: undefined, store, now } as ContributedRouteRequest);
  };

  it("GET /playbooks/:id/runs and GET /tasks/playbook_run/:id serve deferred_reason for a deferred run only, never result_json", async () => {
    github();
    const pb = pollPlaybook();
    const sessions = stubSessions();
    await pollAndTick(T1, sessions);
    await defer(1, { reason: "a /automate run is live" });
    sessions.end(1, "completed");
    const deferred = await settledRun(runs()[0]?.id as number, "deferred");
    await pollAndTick(T2, sessions);
    sessions.end(2, "completed");
    const done = await settledRun(runs()[1]?.id as number, "done");

    const history = (await get(playbookHistoryRoutes, "/playbooks/:id/runs", { id: String(pb.id) })).body as { runs: Record<string, unknown>[] };
    expect(history.runs.map((r) => [r.id, r.status, r.deferred_reason])).toEqual([
      [done.id, "done", undefined],
      [deferred.id, "deferred", "a /automate run is live"],
    ]);
    expect(history.runs[0]).not.toHaveProperty("deferred_reason");
    expect(history.runs[1]).not.toHaveProperty("result_json");

    const card = (await get(tasksRoutes, "/tasks/:kind/:id", { kind: "playbook_run", id: String(deferred.id) })).body as { item: { state: string }; runs: Record<string, unknown>[] };
    expect(card.item.state).toBe("deferred");
    expect(card.runs).toEqual([expect.objectContaining({ id: deferred.id, status: "deferred", deferred_reason: "a /automate run is live" })]);
    expect(card.runs[0]).not.toHaveProperty("result_json");
    const doneCard = (await get(tasksRoutes, "/tasks/:kind/:id", { kind: "playbook_run", id: String(done.id) })).body as { runs: Record<string, unknown>[] };
    expect(doneCard.runs[0]).not.toHaveProperty("deferred_reason");
    expect(doneCard.runs[0]).not.toHaveProperty("result_json");
  });
});
