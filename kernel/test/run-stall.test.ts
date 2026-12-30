// D91: the run stall net. Live case, run automate-2026-12-09-005520, 2026-12-14: at about 02:20Z `wave-build` stopped on
// a merge conflict in wave 5. The coordinator ended its turn asking the owner to settle the clash, in plain text; its
// last words and `auto-resume: held — nothing to resume (answer)` sit in `<run>.auto-resume.log`. Every lane was
// `awaiting_merge` (a state the coordinator drives, so D87's lane watchdog has no wait for it), no kernel session was
// running, no launch was queued and no card was pending: the run sat silent for about an hour. Whatever the cause, a run
// that is not finished, with no lane working, nothing starting or running for it and no card in front of anyone, must
// reach the owner as "needs you" with the coordinator's last message, within the owner's watchdog period. An owner's
// stop (or the update hold) is not a stall. Never a real Loomwright, lane process or model.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agentSettingsPath } from "../src/agents/index.js";
import { approvalView, decideApproval, getApproval } from "../src/approvals/store.js";
import { AUTOMATE_RUN_KEY } from "../src/automate/launch.js";
import { queuedRuns } from "../src/automate/run-queue.js";
import { LOOMWRIGHT_DUE_WORK, registerLoomwrightCockpit } from "../src/console/loomwright.js";
import { useHost } from "../src/host/current.js";
import { wakeCoordinators } from "../src/loomwright/coordinator-wake.js";
import type { CoordinatorWakeDeps, WakeDoc } from "../src/loomwright/coordinator-wake.js";
import { writeLaneWatchdog } from "../src/loomwright/lane-watchdog.js";
import { openLaneRuns } from "../src/loomwright/lane-watch.js";
import type { LaneRunRow } from "../src/loomwright/lane-watch.js";
import type { ScriptRun } from "../src/loomwright/lanes.js";
import {
  RUN_STALL_CARD_SOURCE,
  RUN_STALL_ENDED_EVENT,
  RUN_STALL_SETTLED_EVENT,
  RUN_STALL_STARTED_EVENT,
  lastCoordinatorMessage,
  settleStallCards,
  stallBlock,
  watchRunStall,
} from "../src/loomwright/run-stall.js";
import { enqueueEvent } from "../src/loop/index.js";
import { detectSystemWake, wakeUnread } from "../src/loop/system-wake.js";
import { RUN_STEP_ENDED_EVENT, startRunStep } from "../src/sessions/run-steps.js";
import { isProcessGroupAlive, killGroupUntilGone } from "../src/sessions/spawner.js";
import { Store } from "../src/store/index.js";
import { makeCheckout, writeRunLock } from "./fixtures/loomwright-run-files/harness.js";
import { standInHost } from "./host-stand-in.js";
import { fakeEventSessions, makePluginDir } from "./session-fakes.js";

const RUN = "automate-2026-12-09-005520";
const COORD = 583;
const T0 = new Date("2026-12-14T02:23:00.000Z");
const at = (minutes: number): Date => new Date(T0.getTime() + minutes * 60_000);

/** The coordinator's final words as Loomwright's resumer logged them (abridged from the live log). */
const LOGGED_TEXT =
  "Wave 5's build stopped on a conflict, so the run is paused and nothing new starts.\n\n**The build stop**\n```\nwave-build: STOPPED — conflict merging L15 (PR #1189) in loomwright/skills/automate-loop/lanes.md\n```\nYour decision: settle the clash by hand in the work copy, or fix it on item 15's own pull request and re-run the build.";
/** What the kernel's own coordinator session said last, earlier than the log's line. */
const SESSION_TEXT = "Wave 5 is ready for its build. Running wave-build for L13, L14 and L15.";

let tmp: string;
let store: Store;
let checkout: string;
let install: string;
const sessionStatus = new Map<number, string>();

function runFile(status = "running"): void {
  const dir = join(checkout, ".supervisor", "automate");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${RUN}.md`), `# Automate Run: ${RUN} — all open backlog items (parallel 3)\n## Status: ${status}\n## Run Config\n- mode: safe | limit: 43\n- parallel: 3\n## Current\n- item: null | status: running | pr: null | branch: null\n- pause_reason: null\n- wave: 5\n`);
}

/** `<run>.auto-resume.log` as Loomwright's resumer appends it: the coordinator's stream-json, then the resumer's own lines. */
function resumerLog(text = LOGGED_TEXT, writtenAt = at(-4).toISOString()): void {
  const result = { type: "result", subtype: "success", is_error: false, result: text, session_id: "7ea51a7c", written_at: writtenAt };
  const lines = [
    "auto-resume: wave_closed — resumed the coordinator (pid 54323) — https://github.com/o/r/pull/1186 merged",
    JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: "Checking the lanes." }] } }),
    JSON.stringify(result),
    "auto-resume: held — claimed by pid 54323 (wave_closed, since 2026-12-13T21:24:44Z)",
    "auto-resume: held — nothing to resume (answer)",
  ];
  writeFileSync(join(checkout, ".supervisor", "automate", `${RUN}.auto-resume.log`), `${lines.join("\n")}\n`);
}

/** The run's coordinator, its launch and its session, ended `status` at T0 less `endedMinutes`, with its last words. */
function coordinator(status = "completed", reason = "result_success", endedMinutes = -10): LaneRunRow {
  const run = { repo: "o/r", backlog: join(checkout, ".supervisor", "requirements", "_BACKLOG.md"), checkout, playbook: 5, playbook_version: 2, task: null, source_session: 210, flags: { limit: 43, parallel: 3 } };
  const q = enqueueEvent(store, { kind: "message", payload: { agent: "mason", [AUTOMATE_RUN_KEY]: run } }, at(-60)).id;
  store.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(q);
  const ended = at(endedMinutes).toISOString();
  store.prepare("INSERT INTO sessions (id, agent, status, cwd, ended_at) VALUES (?, 'mason', ?, ?, ?)").run(COORD, status, checkout, ended);
  store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: COORD }));
  store.prepare("INSERT INTO session_output (session_id, seq, kind, payload_json) VALUES (?, 1, 'assistant_text', ?)").run(COORD, JSON.stringify({ text: SESSION_TEXT }));
  store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'session_status', 'kernel', ?, ?)").run(ended, COORD, JSON.stringify({ from: "running", to: status, reason }));
  sessionStatus.set(COORD, status);
  store.prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, 'mason', 'x', ?)").run(checkout, RUN, COORD, at(-600).toISOString());
  return openLaneRuns(store)[0] as LaneRunRow;
}

/** Today's live read: every lane `awaiting_merge`, the run `running`. */
const LIVE_LANES = [["L13", "awaiting_merge"], ["L14", "awaiting_merge"], ["L15", "awaiting_merge"]] as const;
// D95: lanes awaiting_merge that no wave lists (wave-build stopped or died before the wave PR) are now a D87 wait, woken
// once and then carded by the watchdog. The run stall net keeps what no lane wait covers: here the wave PR the owner
// has open (as #1192 was when D91 was checked live).
const LIVE_WAVES = [{ pr: "https://github.com/vikashruhilgit/loomwright/pull/1192", state: "open", lanes: ["L13", "L14", "L15"] }] as const;
const doc = (lanes: readonly (readonly [string, string])[] = LIVE_LANES, runStatus = "running"): WakeDoc => ({ run_status: runStatus, lanes: lanes.map(([lane, state]) => ({ lane, state })), waves: LIVE_WAVES.map((w) => ({ ...w, lanes: [...w.lanes] })) });

const deps = (now: Date, over: Partial<CoordinatorWakeDeps> = {}): CoordinatorWakeDeps => ({
  installOf: () => install,
  getSession: (id) => (sessionStatus.has(id) ? { status: sessionStatus.get(id) as string } : undefined),
  now: () => now,
  killSwitchEngaged: () => false,
  holderAlive: () => true,
  ...over,
});

const pendingCards = (): { id: number; display: string | undefined; payload: Record<string, unknown> }[] =>
  store
    .prepare<[], number>("SELECT id FROM approvals WHERE status = 'pending' ORDER BY id")
    .pluck()
    .all()
    .map((id) => {
      const view = approvalView(store, getApproval(store, id) as NonNullable<ReturnType<typeof getApproval>>);
      return { id, display: view.display, payload: view.payload as Record<string, unknown> };
    });

const kinds = (kind: string): unknown[] => store.prepare("SELECT json_extract(payload_json, '$.why') FROM events WHERE kind = ? ORDER BY id").pluck().all(kind);

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-run-stall-"));
  const dataDir = join(tmp, "data");
  store = new Store({ dataDir });
  checkout = makeCheckout(tmp, "loomwright");
  install = join(tmp, "lw");
  mkdirSync(join(install, ".claude-plugin"), { recursive: true });
  writeFileSync(join(install, ".claude-plugin", "plugin.json"), JSON.stringify({ version: "18.19.0" }));
  const file = agentSettingsPath(dataDir, "mason");
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, JSON.stringify({ model: "claude-sonnet-5-5", permission_mode: "default", tool_policy: { allowedTools: ["Read"], allowedBashPrefixes: [] }, connectors: { github: "write" }, workspaces: [checkout] }));
  store.prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES ('mason', 'Mason', 'crab', 'crew-teal', 'active', 'owner', '{}')").run();
  store.prepare("INSERT INTO playbooks (id, slug, name, owning_agent, intent, version, mode, merge_requirement, status) VALUES (5, 'pb5', 'pb5', 'mason', 'Hand tickets over', 2, 'live', 'none', 'enabled')").run();
  sessionStatus.clear();
  runFile();
  resumerLog();
});

afterEach(() => {
  store.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe("today's state: lanes awaiting_merge, coordinator ended, no card pending", () => {
  it("is a stall: after the owner's period the owner gets one card quoting the coordinator's last message, and a notification", async () => {
    const run = coordinator();
    expect(stallBlock(store, run, doc(), deps(T0))).toBeUndefined();
    const status: ScriptRun = async () => ({ code: 0, stdout: `${JSON.stringify({ run_status: "running", lanes: LIVE_LANES.map(([lane, state]) => ({ lane, state })), waves: LIVE_WAVES })}\n`, stderr: "" });
    // Through the kernel's own pass, as the due work runs it.
    await wakeCoordinators(store, deps(T0, { run: status }));
    expect(store.prepare("SELECT COUNT(*) FROM events WHERE kind = ?").pluck().get(RUN_STALL_STARTED_EVENT)).toBe(1);
    await wakeCoordinators(store, deps(at(19), { run: status }));
    expect(pendingCards()).toEqual([]);
    await wakeCoordinators(store, deps(at(20), { run: status }));
    const cards = pendingCards();
    expect(cards).toHaveLength(1);
    expect(cards[0]?.payload).toMatchObject({ source: RUN_STALL_CARD_SOURCE, lane_run: run.id, parent_run_id: RUN, message: { from: "loomwright_resumer", text: LOGGED_TEXT } });
    expect(cards[0]?.display).toContain("Your decision: settle the clash");
    expect(cards[0]?.display).toContain("L13 awaiting_merge");
    // Review of #522: the Approve hint names no merge (a run stalls on input or a go as well); it points at the message.
    expect(cards[0]?.display).toContain("(do first whatever its message above says it waits on)");
    expect(cards[0]?.display).not.toMatch(/merge first any pull request/i);
    expect(store.prepare("SELECT title FROM notifications").pluck().all()).toEqual([`Run ${RUN} needs you: stopped for 20 min with nothing coming`]);
    const held = store.prepare("SELECT id FROM approvals ORDER BY id DESC LIMIT 1").pluck().get() as number;
    expect(store.prepare("SELECT body FROM notifications").pluck().get()).toContain(`Card ${held} in Approvals resumes the coordinator`);
    // Nothing more while the card is in front of the owner; the card itself does not end the stall.
    await wakeCoordinators(store, deps(at(90), { run: status }));
    expect(pendingCards()).toHaveLength(1);
    expect(queuedRuns(store)).toEqual([]);
  });

  it("time asleep is not time standing still: no card at the wake, and the card counts awake minutes", () => {
    const run = coordinator();
    watchRunStall(store, run, doc(), deps(T0));
    let asleep = 0;
    const readers = { asleepSinceBoot: () => asleep };
    detectSystemWake(store, at(5), readers);
    asleep = 420 * 60_000;
    detectSystemWake(store, at(425), readers);
    expect(watchRunStall(store, run, doc(), deps(at(425)))).toBeUndefined();
    expect(watchRunStall(store, run, doc(), deps(at(440)))).toMatchObject({ step: "card" });
    expect(pendingCards()[0]?.payload).toMatchObject({ quiet_minutes: 20 });
  });

  it("quotes whichever coordinator spoke last: the kernel's own session when it ended after the resumer's line", () => {
    const run = coordinator("completed", "result_success", -1);
    expect(lastCoordinatorMessage(store, run)).toMatchObject({ from: "kernel_session", session: COORD, text: SESSION_TEXT });
    resumerLog(LOGGED_TEXT, at(0).toISOString());
    expect(lastCoordinatorMessage(store, run)).toMatchObject({ from: "loomwright_resumer", text: LOGGED_TEXT });
  });

  it("with no resumer log, the kernel session's last message is quoted", () => {
    rmSync(join(checkout, ".supervisor", "automate", `${RUN}.auto-resume.log`));
    const run = coordinator();
    expect(lastCoordinatorMessage(store, run)).toMatchObject({ from: "kernel_session", text: SESSION_TEXT });
  });

  it("a coordinator message too long for a card is cut, and control characters never reach the card", () => {
    resumerLog(`start\u0007${"x".repeat(9_000)}`);
    const run = coordinator();
    watchRunStall(store, run, doc(), deps(T0));
    watchRunStall(store, run, doc(), deps(at(20)));
    const [card] = pendingCards();
    expect(card?.display?.length).toBeLessThanOrEqual(4_000);
    expect(card?.display).not.toContain("\u0007");
    expect(card?.display).toContain("…");
  });
});

describe("not a stall: something is working, coming or in front of someone, or the owner stopped it", () => {
  const cases: Record<string, (run: LaneRunRow) => { readonly lanes?: readonly (readonly [string, string])[]; readonly runStatus?: string; readonly over?: Partial<CoordinatorWakeDeps>; readonly why: RegExp }> = {
    lane_working: () => ({ lanes: [["L13", "running"], ["L14", "awaiting_merge"]], why: /^lane_working/ }),
    lane_wait_is_d87s: () => ({ lanes: [["L13", "scope_hold"]], why: /^lane_wait/ }),
    run_done: () => {
      runFile("done");
      return { runStatus: "done", why: /^run_done/ };
    },
    run_lock_held: () => {
      writeRunLock(checkout, process.pid);
      return { why: /^run_lock_held/ };
    },
    run_session_live: () => {
      // A kernel run session of the checkout (another launch's), still running.
      const q = enqueueEvent(store, { kind: "message", payload: { agent: "mason", [AUTOMATE_RUN_KEY]: { kind: "resume", run_id: RUN, checkout } } }, at(-2)).id;
      store.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(q);
      store.prepare("INSERT INTO sessions (id, agent, status, cwd) VALUES (600, 'mason', 'running', ?)").run(checkout);
      store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: 600 }));
      return { why: /run_session_live|coordinator_live/ };
    },
    resume_queued: (run) => {
      enqueueEvent(store, { kind: "message", payload: { agent: "mason", [AUTOMATE_RUN_KEY]: { kind: "resume", run_id: RUN, checkout: run.checkout } } }, T0);
      return { why: /^resume_queued/ };
    },
    manager_live: () => {
      // The Manager's session that this project's stop wake started (as live, queue 14476 started session 584).
      store.prepare("INSERT INTO saved_workspaces (id, path, repo, added_at, last_used_at) VALUES (3, ?, 'o/r', 't', 't')").run(checkout);
      store.prepare("INSERT INTO loomwright_project_crew (workspace_id, manager, set_at) VALUES (3, 'mason', 't')").run();
      const q = enqueueEvent(store, { kind: "message", payload: { agent: "mason", text: `A run in project ${checkout} stopped: session ${COORD} ended its turn.` }, sourceRef: `lw-manager-stop:${COORD}` }, T0).id;
      store.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(q);
      store.prepare("INSERT INTO sessions (id, agent, status, cwd) VALUES (601, 'mason', 'starting', '/memory/mason')").run();
      store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:start-session`, JSON.stringify({ session_id: 601 }));
      return { why: /^manager_live: session 601/ };
    },
    manager_wake_queued: () => {
      store.prepare("INSERT INTO saved_workspaces (id, path, repo, added_at, last_used_at) VALUES (3, ?, 'o/r', 't', 't')").run(checkout);
      store.prepare("INSERT INTO loomwright_project_crew (workspace_id, manager, set_at) VALUES (3, 'mason', 't')").run();
      enqueueEvent(store, { kind: "message", payload: { agent: "mason", text: `A run in project ${checkout} stopped: session ${COORD} ended its turn.` }, sourceRef: `lw-manager-stop:${COORD}` }, T0);
      return { why: /^manager_wake_queued/ };
    },
    card_pending: (run) => {
      store.prepare("INSERT INTO approvals (requesting_agent, action, payload_json, status, requested_at) VALUES ('mason', 'Lane L15 asks: AUT-WAIVE', ?, 'pending', ?)").run(JSON.stringify({ source: "lane-question", lane_run: run.id, lane: "L15" }), T0.toISOString());
      return { why: /^card_pending/ };
    },
    owner_stop: () => {
      store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'session_status', 'kernel', ?, ?)").run(at(-5).toISOString(), COORD, JSON.stringify({ reason: "owner_stop" }));
      return { why: /^owner_stop/ };
    },
    update_hold: () => {
      store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'session_status', 'kernel', ?, ?)").run(at(-5).toISOString(), COORD, JSON.stringify({ reason: "update_hold" }));
      return { why: /^update_hold/ };
    },
    lanes_stopped: (run) => {
      store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'lane_stop', 'owner', ?, ?)").run(at(-5).toISOString(), COORD, JSON.stringify({ lane_run: run.id }));
      return { why: /^lanes_stopped/ };
    },
    kill_switch: () => ({ over: { killSwitchEngaged: () => true }, why: /^kill_switch/ }),
  };

  for (const [name, setUp] of Object.entries(cases)) {
    it(`${name}: no stall, no card`, () => {
      const run = coordinator();
      const c = setUp(run);
      const d = doc(c.lanes ?? LIVE_LANES, c.runStatus ?? "running");
      expect(stallBlock(store, run, d, deps(T0, c.over))).toMatch(c.why);
      watchRunStall(store, run, d, deps(T0, c.over));
      watchRunStall(store, run, d, deps(at(500), c.over));
      expect(pendingCards().filter((x) => x.payload.source === RUN_STALL_CARD_SOURCE)).toEqual([]);
      expect(store.prepare("SELECT COUNT(*) FROM events WHERE kind = ?").pluck().get(RUN_STALL_STARTED_EVENT)).toBe(0);
    });
  }

  it("the same crew member managing ANOTHER project, busy there, does not mask this project's stall (review of #474)", () => {
    const run = coordinator();
    const other = makeCheckout(tmp, "other-project");
    store.prepare("INSERT INTO saved_workspaces (id, path, repo, added_at, last_used_at) VALUES (3, ?, 'o/r', 't', 't'), (4, ?, 'o/s', 't', 't')").run(checkout, other);
    store.prepare("INSERT INTO loomwright_project_crew (workspace_id, manager, set_at) VALUES (3, 'mason', 't'), (4, 'mason', 't')").run();
    // A live session from a wake for the other project, a queued wake for it, and a page run of it.
    const q = enqueueEvent(store, { kind: "message", payload: { agent: "mason", text: `A run in project ${other} stopped: session 700 ended its turn.` }, sourceRef: "lw-manager-stop:700" }, T0).id;
    store.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(q);
    store.prepare("INSERT INTO sessions (id, agent, status, cwd) VALUES (701, 'mason', 'running', '/memory/mason')").run();
    store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:start-session`, JSON.stringify({ session_id: 701 }));
    enqueueEvent(store, { kind: "message", payload: { agent: "mason", text: `Lane L1 of parallel run r in project ${other} asks AUT-WAIVE.` }, sourceRef: "lw-manager-lane:9:L1:t" }, T0);
    enqueueEvent(store, { kind: "message", payload: { agent: "mason", text: "x" }, sourceRef: "lw-manager-run:4:r2:paused:none" }, T0);
    expect(stallBlock(store, run, doc(), deps(T0))).toBeUndefined();
  });

  it("an owner's lane stop under an EARLIER coordinator session is not this stop (live: event 117517, session 549, a day before)", () => {
    const run = coordinator();
    store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'lane_stop', 'owner', 549, ?)").run(at(-600).toISOString(), JSON.stringify({ lane_run: run.id, why: "owner_stop" }));
    expect(stallBlock(store, run, doc(), deps(T0))).toBeUndefined();
  });

  it("a run whose every item left is being built in another run is not stalled, and asks nothing (D298)", () => {
    const run = coordinator();
    const file = join(checkout, ".supervisor", "automate", `${RUN}.md`);
    writeFileSync(file, `# Automate Run: ${RUN}\n## Status: paused\n## Run Config\n- parallel: 3\n## Current\n- item: null | status: null | pr: null | branch: null\n- pause_reason: claimed_elsewhere\n`);
    expect(stallBlock(store, run, doc([], "paused"), deps(T0))).toBe("claimed_elsewhere");
    watchRunStall(store, run, doc([], "paused"), deps(T0));
    watchRunStall(store, run, doc([], "paused"), deps(at(500)));
    expect(pendingCards()).toEqual([]);
    writeFileSync(file, `# Automate Run: ${RUN}\n## Status: paused\n## Run Config\n- parallel: 3\n## Current\n- item: null | status: null | pr: null | branch: null\n- pause_reason: no_pr_stop\n`);
    expect(stallBlock(store, run, doc([], "paused"), deps(T0))).toBeUndefined();
  });

  it("off: the owner turned the watchdog off, so the stall is recorded and nothing is asked", () => {
    const run = coordinator();
    writeLaneWatchdog(store, { after_minutes: 5, action: "off" }, T0);
    watchRunStall(store, run, doc(), deps(T0));
    watchRunStall(store, run, doc(), deps(at(500)));
    expect(pendingCards()).toEqual([]);
  });
});

describe("the card's life", () => {
  it("is withdrawn when the run moves on; a later stall is a new stall with its own card", () => {
    const run = coordinator();
    watchRunStall(store, run, doc(), deps(T0));
    watchRunStall(store, run, doc(), deps(at(20)));
    const first = pendingCards()[0]?.id as number;
    watchRunStall(store, run, doc([["L13", "running"]]), deps(at(21)));
    expect(pendingCards()).toEqual([]);
    expect(kinds(RUN_STALL_ENDED_EVENT)).toEqual([expect.stringMatching(/^lane_working/)]);
    expect(store.prepare("SELECT json_extract(payload_json, '$.outcome') FROM events WHERE kind = ?").pluck().all(RUN_STALL_SETTLED_EVENT)).toEqual(["withdrawn"]);
    watchRunStall(store, run, doc(), deps(at(30)));
    watchRunStall(store, run, doc(), deps(at(49)));
    expect(pendingCards()).toEqual([]);
    watchRunStall(store, run, doc(), deps(at(50)));
    expect(pendingCards()[0]?.id).toBeGreaterThan(first);
  });

  it("the owner's yes queues one resume of the coordinator, which ends the stall; a no leaves the run and nothing more is asked", () => {
    const run = coordinator();
    watchRunStall(store, run, doc(), deps(T0));
    watchRunStall(store, run, doc(), deps(at(20)));
    const id = pendingCards()[0]?.id as number;
    decideApproval(store, { id, decision: "once", by: "owner" }, at(21));
    expect(settleStallCards(store, at(22))).toEqual([{ approval_id: id, outcome: "woke" }]);
    expect(settleStallCards(store, at(23))).toEqual([]);
    expect(queuedRuns(store)).toEqual([expect.objectContaining({ kind: "resume" })]);
    expect(stallBlock(store, run, doc(), deps(at(23)))).toMatch(/^resume_queued/);

    // The resumed coordinator ended its turn the same way: a new stall, a new card, and this time the owner says no.
    store.prepare("UPDATE event_queue SET status = 'done'").run();
    watchRunStall(store, run, doc(), deps(at(24)));
    watchRunStall(store, run, doc(), deps(at(25)));
    watchRunStall(store, run, doc(), deps(at(45)));
    const second = pendingCards()[0]?.id as number;
    expect(second).toBeGreaterThan(id);
    decideApproval(store, { id: second, decision: "deny", by: "owner" }, at(46));
    expect(settleStallCards(store, at(47))).toEqual([{ approval_id: second, outcome: "left" }]);
    watchRunStall(store, run, doc(), deps(at(400)));
    expect(pendingCards()).toEqual([]);
  });
});

describe("on Windows, while the PC hasn't said yet how long it slept", () => {
  // The whole tick, as the kernel runs it: Loomwright's `lane-status` is a script that prints the live read.
  let awaited: boolean;
  let slept: number | undefined;
  let clock: Date;
  let ends: (() => void)[];
  beforeEach(() => {
    awaited = false;
    slept = 0;
    clock = T0;
    const lw = makePluginDir(tmp);
    writeFileSync(join(lw, "scripts", "automate-lanes.sh"), `cat <<'JSON'\n${JSON.stringify(doc())}\nJSON\n`);
    coordinator();
    store.prepare("UPDATE sessions SET loomwright_path = ? WHERE id = ?").run(lw, COORD);
    const pc = standInHost();
    const before = useHost({ ...pc, power: { ...pc.power, awaited: () => awaited, asleepSinceBoot: () => (awaited ? undefined : slept) } });
    const sessions = { ...fakeEventSessions({ firstId: 900 }).sessions, getSession: (id: number) => (id === COORD ? { id, status: "completed" } : undefined) };
    const unregister = registerLoomwrightCockpit(store, {
      now: () => clock,
      sessions: sessions as never,
      wrightSettings: () => undefined,
      baseEnv: {},
      homeDir: () => tmp,
      loomwright: { installedPluginsPath: join(tmp, "none.json") },
      readRunState: () => ({ ok: true, runs: [], lock: { held: false, pid: null } }),
      killSwitchEngaged: () => false,
      lanes: { laneCommandEnv: () => ({}), stopSession: async () => undefined },
    });
    ends = [unregister, () => void useHost(before)];
  });
  afterEach(() => ends.forEach((end) => end()));

  const tick = async (to: Date): Promise<void> => {
    clock = to;
    await LOOMWRIGHT_DUE_WORK({ store, now: () => clock });
    // The coordinator pass runs off the tick.
    await new Promise((done) => setTimeout(done, 300));
  };
  const started = (): unknown => store.prepare("SELECT COUNT(*) FROM events WHERE kind = ?").pluck().get(RUN_STALL_STARTED_EVENT);

  it("no run is told as stuck for the sleep, neither during the wait nor after it", async () => {
    // Pin: running the coordinator pass during the wait raises the card for the 7 hours the PC slept.
    await tick(T0);
    expect(started()).toBe(1);
    awaited = true;
    await tick(at(420));
    expect(wakeUnread(store)).toBe(true);
    expect(pendingCards()).toEqual([]);
    awaited = false;
    slept = 420 * 60_000;
    await tick(new Date(at(420).getTime() + 5_000));
    expect(wakeUnread(store)).toBe(false);
    expect(pendingCards()).toEqual([]);
    await tick(at(441));
    expect(pendingCards()).toHaveLength(1);
  });

  it("a run's step that ended in the sleep is judged only once the sleep is known, and is told with it", async () => {
    // Pin: running the run-step check during the wait records the step as died, with no word of the sleep.
    const step = await startRunStep(store, { sessionId: COORD, command: "sleep 600", cwd: checkout, env: { PATH: "/usr/bin:/bin" } }, T0);
    const ended = (): unknown[] => store.prepare<[string], string>("SELECT payload_json FROM events WHERE kind = ?").pluck().all(RUN_STEP_ENDED_EVENT).map((p) => JSON.parse(p));
    try {
      await tick(T0);
      expect(ended()).toEqual([]);
    } finally {
      await killGroupUntilGone(step.pgid);
    }
    await vi.waitFor(() => expect(isProcessGroupAlive(step.pgid)).toBe(false), { timeout: 5_000 });
    awaited = true;
    await tick(at(420));
    expect(wakeUnread(store)).toBe(true);
    expect(ended()).toEqual([]);
    awaited = false;
    slept = 420 * 60_000;
    await tick(new Date(at(420).getTime() + 5_000));
    expect(wakeUnread(store)).toBe(false);
    await vi.waitFor(() => expect(ended()).toEqual([expect.objectContaining({ step: step.step, outcome: "died", after_sleep: { from: expect.any(String), to: expect.any(String) } })]));
  });

  it("a card the owner has decided is handed on at once", async () => {
    // Pin: leaving the decided cards to the waiting coordinator pass queues nothing here.
    await tick(T0);
    for (const m of [5, 10, 15, 20]) await tick(at(m));
    const id = pendingCards()[0]?.id as number;
    awaited = true;
    decideApproval(store, { id, decision: "once", by: "owner" }, at(420));
    await tick(at(420));
    expect(wakeUnread(store)).toBe(true);
    expect(queuedRuns(store)).toEqual([expect.objectContaining({ kind: "resume" })]);
  });
});
