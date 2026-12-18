// D149: the lane watchdog tells a lane that waits on purpose from a stalled one, and asks the owner once per wait.
//
// Live case, run automate-2026-12-17-202218, 2026-12-18 (the owner's studio.db and run files, read only). Four lanes;
// L3 was held at 15:19Z by a Serialize answer ("scope re-gate: L3 serialize — scope_wait: L1"), so lane-status reads it
// `scope_hold` with `scope_wait: {after: "L1", ready: false}` while L1 still runs. L2 parked `escalated` for the owner's
// merge of PR #1233 with its merge watcher running (marker `automate-2026-12-17-202218-L2.merge-watch`: pid 44387, the
// PR's URL; `ps` shows `automate-merge-watch.sh … pull/1233`). Neither had anything for the coordinator to do, yet the
// watchdog woke the coordinator for L3 at 04:24Z (770 min "quiet"), released L3's hold at 04:46Z, woke it for L2 at
// 04:46Z, and at 05:26Z raised cards #238 and #239 ("Wake its coordinator now?", events 135837 and 135840). L4's own
// wake at 05:27Z withdrew both as `wake_came`, and D87's rule let a later period ask again for the same unchanged waits:
// a card the owner can only deny, about every 38 min. No process runs: `ps` is a stub and every lane file is a fixture.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agentSettingsPath } from "../src/agents/index.js";
import { AUTOMATE_RUN_KEY } from "../src/automate/launch.js";
import { queuedRuns } from "../src/automate/run-queue.js";
import { parseWakeDoc } from "../src/loomwright/coordinator-wake.js";
import type { CoordinatorWakeDeps, WakeDoc } from "../src/loomwright/coordinator-wake.js";
import { LANE_WATCHDOG_SETTLED_EVENT, laneWaitPurpose, settleWatchdogCards, watchLanes } from "../src/loomwright/lane-watchdog.js";
import { openLaneRuns } from "../src/loomwright/lane-watch.js";
import type { LaneRunRow } from "../src/loomwright/lane-watch.js";
import type { PsRead } from "../src/loomwright/lanes.js";
import { enqueueEvent } from "../src/loop/index.js";
import { recheckRunCards } from "../src/sessions/step-loop.js";
import { WAKE_CAME_OUTCOME } from "../src/sessions/kernel-cards.js";
import { Store } from "../src/store/index.js";
import { makeCheckout } from "./fixtures/loomwright-run-files/harness.js";

const RUN = "automate-2026-12-17-202218";
const COORD = 802;
const PR_L2 = "https://github.com/vikashruhilgit/loomwright/pull/1233";
const WATCHER_PID = 44387;
const T0 = new Date("2026-12-18T04:00:00.000Z");
const at = (minutes: number): Date => new Date(T0.getTime() + minutes * 60_000);

let tmp: string;
let store: Store;
let checkout: string;
let lanesRoot: string;
const sessionStatus = new Map<number, string>();
/** The processes `ps` sees, by pid: the command line. */
let procs: Map<number, string>;
const ps: PsRead = (pid) => {
  const command = procs.get(pid);
  return command === undefined ? undefined : { lstart: "Fri Dec 18 09:54:52 2026", command };
};
const watcherCommand = (pr: string): string =>
  `bash /Users/x/.claude/plugins/cache/atelier/loomwright/18.28.0/scripts/automate-merge-watch.sh ${lanesRoot}/L2/.supervisor/automate/${RUN}-L2.md .supervisor/requirements/2026-11-13-220043-ci-check-blocks-unexplained-jargon.md ${pr}`;

function runFile(): void {
  const dir = join(checkout, ".supervisor", "automate");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${RUN}.md`), `# Automate Run: ${RUN} — all open backlog items (parallel 4)\n## Status: running\n## Run Config\n- mode: safe | limit: 4\n- parallel: 4\n## Current\n- item: null | status: null | pr: null | branch: null\n- pause_reason: null\n`);
}

/** L2's merge watcher marker, as `automate-merge-watch.sh` writes it (tab-separated `key value` lines). */
function mergeWatchMarker(pid = WATCHER_PID, pr = PR_L2): void {
  const dir = join(lanesRoot, "L2", ".supervisor", "automate");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${RUN}-L2.merge-watch`), `pid\t${pid}\npr_url\t${pr}\nstarted\t2026-12-18T04:24:52Z\n`);
  // Its siblings, which are not markers.
  writeFileSync(join(dir, `${RUN}-L2.merge-watch.log`), "pid\t1\n");
  writeFileSync(join(dir, `${RUN}-L2.merge-watch-reported`), "");
}

/** The run's coordinator, its launch and its session, ended `completed` an hour before T0. */
function coordinator(): LaneRunRow {
  const run = { repo: "o/r", backlog: join(checkout, ".supervisor", "requirements", "_BACKLOG.md"), checkout, playbook: 5, playbook_version: 2, task: null, source_session: 210, flags: { limit: 4, parallel: 4 } };
  const q = enqueueEvent(store, { kind: "message", payload: { agent: "mason", [AUTOMATE_RUN_KEY]: run } }, at(-60)).id;
  store.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(q);
  const ended = at(-60).toISOString();
  store.prepare("INSERT INTO sessions (id, agent, status, cwd, ended_at) VALUES (?, 'mason', 'completed', ?, ?)").run(COORD, checkout, ended);
  store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: COORD }));
  store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'session_status', 'kernel', ?, ?)").run(ended, COORD, JSON.stringify({ from: "running", to: "completed", reason: "result_success" }));
  sessionStatus.set(COORD, "completed");
  store.prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, 'mason', 'x', ?)").run(checkout, RUN, COORD, ended);
  return openLaneRuns(store)[0] as LaneRunRow;
}

/** The lanes of `lane-status --json` the way the live run read at 05:26Z (only the fields the kernel reads). */
function liveStatus(over: { readonly l1?: string; readonly l3Ready?: boolean; readonly l2?: string } = {}): string {
  const lanes = [
    { lane: "L1", state: over.l1 ?? "running", reason: "", path: `${lanesRoot}/L1`, pr: null, scope_wait: null, hold: null },
    { lane: "L2", state: over.l2 ?? "escalated", reason: "parked awaiting_merge: owner's merge", path: `${lanesRoot}/L2`, pr: PR_L2, scope_wait: null, hold: null },
    {
      lane: "L3",
      state: "scope_hold",
      reason: over.l3Ready === true ? "re-run the serialize now" : "re-run the serialize once L1 reads ready_for_release or closes out",
      path: `${lanesRoot}/L3`,
      pr: null,
      scope_wait: { after: "L1", ready: over.l3Ready ?? false },
      hold: null,
    },
  ];
  return `${JSON.stringify({ schema_version: 1, parent_run_id: RUN, run_status: "running", wave_mode: "off", waves: [], lanes })}\n`;
}

const docOf = (out: string): WakeDoc => parseWakeDoc(out) as WakeDoc;

const deps = (now: Date, over: Partial<CoordinatorWakeDeps> = {}): CoordinatorWakeDeps => ({
  installOf: () => undefined,
  getSession: (id) => (sessionStatus.has(id) ? { status: sessionStatus.get(id) as string } : undefined),
  now: () => now,
  killSwitchEngaged: () => false,
  holderAlive: () => true,
  ps,
  ...over,
});

const pendingCards = (): { id: number; payload: Record<string, unknown> }[] =>
  store
    .prepare<[], { id: number; payload_json: string }>("SELECT id, payload_json FROM approvals WHERE status = 'pending' ORDER BY id")
    .all()
    .map((r) => ({ id: r.id, payload: JSON.parse(r.payload_json) as Record<string, unknown> }));

const stepsTaken = (): string[] => store.prepare("SELECT json_extract(payload_json, '$.lane') || ' ' || json_extract(payload_json, '$.step') FROM events WHERE kind = 'lane_watchdog' ORDER BY id").pluck().all() as string[];

/** A coordinator session woken for the run that ran and ended `completed` at `endedAt`, the lanes where they were. */
function wokenAndEnded(id: number, endedAt: Date): void {
  for (const q of queuedRuns(store)) {
    store.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(q.queue_id);
    store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q.queue_id}:automate-run`, JSON.stringify({ session_id: id }));
  }
  store.prepare("INSERT INTO sessions (id, agent, status, cwd, ended_at) VALUES (?, 'mason', 'completed', ?, ?)").run(id, checkout, endedAt.toISOString());
  sessionStatus.set(id, "completed");
}

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-d149-"));
  const dataDir = join(tmp, "data");
  store = new Store({ dataDir });
  checkout = makeCheckout(tmp, "loomwright");
  lanesRoot = join(tmp, "loomwright-lanes", RUN);
  const file = agentSettingsPath(dataDir, "mason");
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, JSON.stringify({ model: "claude-sonnet-5-5", permission_mode: "default", tool_policy: { allowedTools: ["Read"], allowedBashPrefixes: [] }, connectors: { github: "write" }, workspaces: [checkout] }));
  store.prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES ('mason', 'Mason', 'crab', 'crew-teal', 'active', 'owner', '{}')").run();
  store.prepare("INSERT INTO playbooks (id, slug, name, owning_agent, intent, version, mode, merge_requirement, status) VALUES (5, 'pb5', 'pb5', 'mason', 'Hand tickets over', 2, 'live', 'none', 'enabled')").run();
  sessionStatus.clear();
  procs = new Map([[WATCHER_PID, watcherCommand(PR_L2)]]);
  runFile();
  mergeWatchMarker();
});

afterEach(() => {
  store.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe("lane-status's own words reach the watchdog", () => {
  it("reads each lane's scope_wait and checkout from the live document; a malformed one reads as none", () => {
    const doc = docOf(liveStatus());
    expect(doc.lanes.find((l) => l.lane === "L3")).toMatchObject({ state: "scope_hold", scope_wait: { after: "L1", ready: false }, path: `${lanesRoot}/L3` });
    expect(doc.lanes.find((l) => l.lane === "L2")).toEqual({ lane: "L2", state: "escalated", path: `${lanesRoot}/L2`, pr: PR_L2 });
    const bad = docOf(`${JSON.stringify({ run_status: "running", waves: [], lanes: [{ lane: "L3", state: "scope_hold", scope_wait: { after: "main; rm", ready: "no" }, path: "rel/../x" }] })}\n`);
    expect(bad.lanes[0]).toEqual({ lane: "L3", state: "scope_hold", pr: null });
  });
});

describe("a lane that waits on purpose is never stuck (defect 1)", () => {
  it("L3, held by Serialize behind a live L1: no wake, no release, no card, however long; the wait is named instead", () => {
    const run = coordinator();
    const doc = docOf(liveStatus());
    expect(laneWaitPurpose(doc, "L3", ps)).toBe("L1 first: a Serialize answer runs L3 after L1, and L1 reads running");
    watchLanes(store, run, doc, deps(T0));
    for (const m of [20, 40, 60, 120, 800]) {
      for (const s of watchLanes(store, run, doc, deps(at(m)))) expect(s.step, `${s.key} at ${m} min`).toBe("waiting");
    }
    expect(queuedRuns(store)).toEqual([]);
    expect(pendingCards()).toEqual([]);
    expect(stepsTaken().filter((s) => s.startsWith("L3"))).not.toContain("L3 release");
    // Named once a period, so the owner's lane page and the event log say why the watchdog leaves it.
    const waiting = store.prepare("SELECT json_extract(payload_json, '$.why') FROM events WHERE kind = 'lane_watchdog' AND json_extract(payload_json, '$.lane') = 'L3'").pluck().all();
    expect(waiting.length).toBeGreaterThan(0);
    expect(waiting.length).toBeLessThanOrEqual(5);
  });

  it("once L1 closes out (or Loomwright reads it released), the Serialize hold is the coordinator's again: woken within one period", () => {
    const run = coordinator();
    watchLanes(store, run, docOf(liveStatus()), deps(T0));
    watchLanes(store, run, docOf(liveStatus()), deps(at(20)));
    const merged = docOf(liveStatus({ l1: "merged" }));
    expect(laneWaitPurpose(merged, "L3", ps)).toBeUndefined();
    // Named at 20 min, so the next look is one period later: L2 still waits for its merge, L3 is the coordinator's.
    expect(watchLanes(store, run, merged, deps(at(39)))).toEqual([]);
    expect(watchLanes(store, run, merged, deps(at(40))).map((s) => [s.key, s.step])).toEqual([
      ["state L2 escalated", "waiting"],
      ["state L3 scope_hold", "wake"],
    ]);
    expect(laneWaitPurpose(docOf(liveStatus({ l3Ready: true })), "L3", ps)).toBeUndefined();
  });

  it("L2, parked for the owner's merge with its merge watcher running: no wake, no card; the wait names the PR", () => {
    const run = coordinator();
    const doc = docOf(liveStatus());
    expect(laneWaitPurpose(doc, "L2", ps)).toBe(`the merge of ${PR_L2}: its merge watcher (pid ${String(WATCHER_PID)}) is running`);
    watchLanes(store, run, doc, deps(T0));
    for (const m of [20, 38, 76, 114]) watchLanes(store, run, doc, deps(at(m)));
    expect(queuedRuns(store)).toEqual([]);
    expect(pendingCards()).toEqual([]);
    expect(stepsTaken().every((s) => s.endsWith(" waiting"))).toBe(true);
  });

  it("a watcher that is gone, or whose pid now runs something else, is no merge wait: the ladder runs as before", () => {
    const doc = docOf(liveStatus());
    procs = new Map();
    expect(laneWaitPurpose(doc, "L2", ps)).toBeUndefined();
    procs = new Map([[WATCHER_PID, "/usr/bin/some-other-process"]]);
    expect(laneWaitPurpose(doc, "L2", ps)).toBeUndefined();
    procs = new Map([[WATCHER_PID, watcherCommand("https://github.com/vikashruhilgit/loomwright/pull/1")]]);
    expect(laneWaitPurpose(doc, "L2", ps)).toBeUndefined();
    // `ps` itself failing reads as no watcher: toward acting, as before D149.
    expect(laneWaitPurpose(doc, "L2", () => { throw new Error("ps timed out"); })).toBeUndefined();
    // A live watcher on a lane in a state that is not a merge park (a stall) does not hide the stall.
    procs = new Map([[WATCHER_PID, watcherCommand(PR_L2)]]);
    expect(laneWaitPurpose(docOf(liveStatus({ l2: "stalled" })), "L2", ps)).toBeUndefined();

    procs = new Map();
    const run = coordinator();
    watchLanes(store, run, doc, deps(T0));
    // L2's wake is queued, and a queued wake is something coming for every lane of the run (L3 is not looked at).
    expect(watchLanes(store, run, doc, deps(at(20))).map((s) => [s.key, s.step])).toEqual([["state L2 escalated", "wake"]]);
  });
});

describe("no repeat card once a wake did nothing and the lane has not moved (defect 2)", () => {
  /** A stalled lane (no purpose) whose wake and card were taken: the live ladder of L2 at 04:46Z and 05:26Z. */
  function ladderToCard(run: LaneRunRow, doc: WakeDoc): number {
    watchLanes(store, run, doc, deps(T0));
    expect(watchLanes(store, run, doc, deps(at(20))).map((s) => s.step)).toEqual(["wake"]);
    wokenAndEnded(803, at(22));
    const steps = watchLanes(store, run, doc, deps(at(60)));
    expect(steps.map((s) => s.step)).toEqual(["card"]);
    return steps[0]?.approval_id as number;
  }
  const stalled = (): WakeDoc => ({ run_status: "running", lanes: [{ lane: "L2", state: "escalated", pr: PR_L2, scope_wait: null, path: `${lanesRoot}/L2` }], waves: [] });

  it("the live shape: another lane's wake withdraws the card as wake_came; the same wait is never asked about again", () => {
    procs = new Map();
    const run = coordinator();
    const doc = stalled();
    const card = ladderToCard(run, doc);
    // 05:27Z: L4's own wake (event 135875) is queued; D103 withdraws the card, its premise gone.
    store.prepare("INSERT INTO events (at, kind, actor, payload_json) VALUES (?, 'coordinator_wake', 'kernel', ?)").run(at(61).toISOString(), JSON.stringify({ lane_run: run.id, parent_run_id: RUN, checkout, keys: ["state L4 escalated"], queue_id: 1, joined: false, owner: "lane_watch", reasons: ["L4 reads escalated"] }));
    recheckRunCards(store, at(61));
    expect(store.prepare("SELECT json_extract(payload_json, '$.outcome') FROM events WHERE kind = ? AND json_extract(payload_json, '$.approval_id') = ?").pluck().get(LANE_WATCHDOG_SETTLED_EVENT, card)).toBe(WAKE_CAME_OUTCOME);
    wokenAndEnded(804, at(63));
    // Before D149: a second card at 99 min, a third at 137, ... Now nothing, for as long as L2 reads escalated.
    for (const m of [99, 137, 175, 400]) expect(watchLanes(store, run, doc, deps(at(m))), `${m} min`).toEqual([]);
    expect(pendingCards()).toEqual([]);
  });

  it("the owner's yes woke the coordinator and the lane did not move: no second card for that wait", () => {
    procs = new Map();
    const run = coordinator();
    const doc = stalled();
    const card = ladderToCard(run, doc);
    store.prepare("UPDATE approvals SET status = 'approved', decision = 'once', decided_by = 'owner', decided_at = ? WHERE id = ?").run(at(61).toISOString(), card);
    expect(settleWatchdogCards(store, at(62))).toEqual([{ approval_id: card, outcome: "woke" }]);
    wokenAndEnded(805, at(64));
    for (const m of [100, 200, 600]) expect(watchLanes(store, run, doc, deps(at(m))), `${m} min`).toEqual([]);
  });

  it("a yes that could not wake anything leaves the wait open to one more card; a lane that moved starts a fresh ladder", () => {
    procs = new Map();
    const run = coordinator();
    const doc = stalled();
    const card = ladderToCard(run, doc);
    // The run was closed when the yes was settled: no wake came, so the premise "no wake coming" still stands.
    store.prepare("INSERT INTO events (at, kind, actor, payload_json) VALUES (?, ?, 'kernel', ?)").run(at(61).toISOString(), LANE_WATCHDOG_SETTLED_EVENT, JSON.stringify({ approval_id: card, lane_run: run.id, outcome: "not_woken", decided_by: "owner" }));
    store.prepare("UPDATE approvals SET status = 'approved', decision = 'once', decided_by = 'owner', decided_at = ? WHERE id = ?").run(at(61).toISOString(), card);
    expect(watchLanes(store, run, doc, deps(at(81))).map((s) => s.step)).toEqual(["card"]);
    // L2 moves to a new state: a new wait, with its own ladder from the first step.
    const moved: WakeDoc = { ...doc, lanes: [{ ...doc.lanes[0], lane: "L2", state: "stalled" }] };
    watchLanes(store, run, moved, deps(at(82)));
    expect(watchLanes(store, run, moved, deps(at(102))).map((s) => [s.key, s.step])).toEqual([["state L2 stalled", "wake"]]);
  });
});
