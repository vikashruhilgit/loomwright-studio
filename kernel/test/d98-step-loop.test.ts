// D98: the kernel stops waking a coordinator whose kernel run step keeps failing the same way, and asks the owner once.
//
// Live case, run automate-2026-12-09-005520, 2026-12-15 (the owner's studio.db, read only): sessions 607, 609 and 611
// each re-ran `automate-wave.sh wave-build`; the kernel ran each as a D95 step, each was refused or stopped at once
// (events 123584 exit 1, 123671 exit 2, 123768 exit 1), and each end woke a new coordinator (123606, 123673, 123770)
// with no lane, PR or owner event between. The steps below carry those three ends' own exit codes and last lines.
// No process runs: each step's exit file and output are written as the wrapper writes them.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agentSettingsPath } from "../src/agents/index.js";
import { AUTOMATE_RUN_KEY } from "../src/automate/launch.js";
import { decideApproval } from "../src/approvals/store.js";
import { STEP_LOOP_CARD_SOURCE } from "../src/approvals/store.js";
import { queuedRuns } from "../src/automate/run-queue.js";
import { cardKindOf } from "../src/gateway/cards.js";
import { openLaneRuns } from "../src/loomwright/lane-watch.js";
import type { LaneRunRow } from "../src/loomwright/lane-watch.js";
import { enqueueEvent } from "../src/loop/index.js";
import { checkRunSteps, sessionWorkFacts } from "../src/sessions/run-steps.js";
import type { RunStepOutcome, RunStepProcs } from "../src/sessions/run-steps.js";
import { RUN_STEP_LOOP_EVENT, STEP_LOOP_REPEAT_CEILING, stepKind } from "../src/sessions/step-loop.js";
import { resolvedPath } from "../src/protected-paths.js";
import { Store } from "../src/store/index.js";
import { makeCheckout } from "./fixtures/loomwright-run-files/harness.js";

const RUN = "automate-2026-12-09-005520";
const T0 = Date.parse("2026-12-15T07:48:33.197Z");
const at = (minutes: number): Date => new Date(T0 + minutes * 60_000);

/** The three live ends, events 123584, 123671, 123768: session, exit code, last line (as recorded, cut at 300). */
const LIVE_ENDS = [
  { session: 607, code: 1, line: "wave-build: refused — local branch wave/automate-2026-12-09-005520-w1 already exists (a STOPPED build? see git worktree list) — remove it (git worktree remove <path>; git branch -D wave/automate-2026-12-09-005520-w1) or pass --wave-branch" },
  { session: 609, code: 2, line: "wave-build: STOPPED — conflict merging L17 (PR #1195) in loomwright/docs/LANE_GATES.md — integrate it: edit each file under .supervisor/wave-conflict/automate-2026-12-09-005520/files/ to keep both sides (wave-plan's conflict rules), then run wave-build" },
  { session: 611, code: 1, line: "wave-build: refused — wave/automate-2026-12-09-005520-w1 holds a stopped build's conflict pack (.supervisor/wave-conflict/automate-2026-12-09-005520) — integrate it and run wave-build .supervisor/automate/automate-2026-12-09-005520.md --wave-branch wave/auto" },
] as const;

let tmp: string;
let store: Store;
let checkout: string;
let run: LaneRunRow;
let n = 0;

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-d98-"));
  const dataDir = join(tmp, "data");
  store = new Store({ dataDir });
  checkout = makeCheckout(tmp, "loomwright");
  const file = agentSettingsPath(dataDir, "lw-manager");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ model: "claude-sonnet-5-5", permission_mode: "default", tool_policy: { allowedTools: ["Read"], allowedBashPrefixes: [] }, workspaces: [checkout] }));
  store.prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES ('lw-manager', 'Manager', 'crab', 'crew-teal', 'active', 'owner', '{}')").run();
  const dir = join(checkout, ".supervisor", "automate");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${RUN}.md`), `# Automate Run: ${RUN} — all open backlog items (parallel 3)\n## Status: running\n## Run Config\n- mode: safe | limit: 43\n- parallel: 3\n## Current\n- item: null | status: null | pr: null | branch: null\n- pause_reason: null\n`);
  // Session 605, the run's linked coordinator, as the kernel launched it.
  const launch = { kind: "resume", run_id: RUN, repo: "vikashruhilgit/loomwright", checkout };
  const q = enqueueEvent(store, { kind: "message", payload: { agent: "lw-manager", [AUTOMATE_RUN_KEY]: launch } }, at(-10)).id;
  store.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(q);
  session(605, at(-10));
  store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: 605 }));
  store.prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, 605, 'lw-manager', 'x', ?)").run(checkout, RUN, at(-10).toISOString());
  run = openLaneRuns(store)[0] as LaneRunRow;
  n = 0;
});

afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

/** A completed coordinator session (each live one had ended by the time its step's end was settled). */
function session(id: number, when: Date): void {
  store.prepare("INSERT OR IGNORE INTO sessions (id, agent, status, cwd, started_at, ended_at) VALUES (?, 'lw-manager', 'completed', ?, ?, ?)").run(id, checkout, when.toISOString(), when.toISOString());
  store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'session_status', 'kernel', ?, ?)").run(when.toISOString(), id, JSON.stringify({ from: "running", to: "completed", reason: "result_success" }));
}

/** The kernel's step marker for session `id`'s command, with its exit status and output already written (the wrapper's files). */
function stepOf(id: number, when: Date, code: number | null, line: string, command = `bash /lw/18.21.0/scripts/automate-wave.sh wave-build ${checkout}/.supervisor/automate/${RUN}.md`): string {
  session(id, when);
  const step = `step-${++n}`;
  const dir = join(tmp, "data", "run-steps", `step-${step}`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "output.log"), `${line}\n`);
  if (code !== null) writeFileSync(join(dir, "exit"), `${code}\n`);
  const marker = { step, session: id, run_id: RUN, checkout: resolvedPath(checkout), command, cwd: checkout, pid: 90000 + n, pgid: 90000 + n, leader_started_at: null, output: join(dir, "output.log"), exit: join(dir, "exit"), started_at: when.toISOString() };
  store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'run_step_started', 'kernel', ?, ?)").run(when.toISOString(), id, JSON.stringify(marker));
  return step;
}

/** Every group is gone: a step is exited (its exit file) or died (none). */
const procs: RunStepProcs = { spawnDetached: () => 0, readLeader: async () => ({ status: "absent" }), isGroupAlive: () => false, killGroup: async () => true };
const getSession = (id: number) => store.prepare<[number], { status: string }>("SELECT status FROM sessions WHERE id = ?").get(id);
const check = (when: Date): Promise<RunStepOutcome[]> => checkRunSteps(store, { now: () => when, getSession, killSwitchEngaged: () => false, procs });
/** The queued wake is delivered (the next coordinator starts). */
const deliver = (): void => void store.prepare("UPDATE event_queue SET status = 'done' WHERE status = 'pending'").run();
const loopCards = () =>
  store
    .prepare<[string], { id: number; status: string; payload_json: string }>("SELECT id, status, payload_json FROM approvals WHERE json_extract(payload_json, '$.source') = ? ORDER BY id")
    .all(STEP_LOOP_CARD_SOURCE)
    .map((c) => ({ ...c, display: store.prepare<[number], string | null>("SELECT json_extract(payload_json, '$.display') FROM events WHERE kind = 'approval_requested' AND json_extract(payload_json, '$.id') = ?").pluck().get(c.id) ?? null }));

/** The live three: each step's end settled in turn, the woken coordinator delivered before the next. */
async function liveThree(): Promise<RunStepOutcome[]> {
  const out: RunStepOutcome[] = [];
  for (const [i, e] of LIVE_ENDS.entries()) {
    stepOf(e.session, at(i * 2), e.code, e.line);
    out.push(...(await check(at(i * 2 + 0.5))));
    deliver();
  }
  return out;
}

describe("the live loop breaks at the ceiling, with one card", () => {
  it("607, 609, 611: the first end wakes, one repeat wakes, the second repeat wakes nothing and raises one card", async () => {
    expect(STEP_LOOP_REPEAT_CEILING).toBe(2);
    const out = await liveThree();
    expect(out.map((o) => o.settled)).toEqual(["woke", "woke", "looped"]);
    expect(out[2]?.why).toBe("step_loop: automate-wave.sh wave-build failed 3 times in a row");
    // Two wakes, not three; nothing queued after the third.
    expect(store.prepare<[], number>("SELECT COUNT(*) FROM events WHERE kind = 'coordinator_wake'").pluck().get()).toBe(2);
    expect(queuedRuns(store)).toHaveLength(0);
    const cards = loopCards();
    expect(cards).toHaveLength(1);
    const card = cards[0] as (typeof cards)[number];
    expect(card.status).toBe("pending");
    // The card names the repeated step and each failure's own exit code and line, in order; no command for the owner.
    expect(card.display).toContain("`automate-wave.sh wave-build` for the run's coordinator 3 times in a row");
    expect(card.display).toMatch(/1\. Session 607's step exited 1 .*already exists/);
    expect(card.display).toMatch(/2\. Session 609's step exited 2 .*STOPPED — conflict merging L17/);
    expect(card.display).toMatch(/3\. Session 611's step exited 1 .*holds a stopped build's conflict pack/);
    expect(card.display).toContain("Approve (Resume it)");
    // Review of #522: the hint is not about a merge (a step can fail for any reason); it points at the report above.
    expect(card.display).toContain("Do first whatever the report above says the run waits on.");
    expect(card.display).not.toMatch(/merge first any pull request/i);
    expect(card.display).toContain("To retire the run, use Retire on its card there.");
    expect(card.display).not.toMatch(/\/automate --resume|loomwright:automate/);
    expect(JSON.parse(card.payload_json)).toMatchObject({ source: STEP_LOOP_CARD_SOURCE, lane_run: run.id, parent_run_id: RUN, kind: "automate-wave.sh wave-build", repeats: 2 });
    expect(store.prepare<[], number>("SELECT COUNT(*) FROM notifications WHERE source = 'kernel:run-step-loop'").pluck().get()).toBe(1);
    const held = store.prepare("SELECT id FROM approvals ORDER BY id DESC LIMIT 1").pluck().get() as number;
    expect(store.prepare("SELECT body FROM notifications WHERE source = 'kernel:run-step-loop'").pluck().get()).toContain(`Card ${held} in Approvals resumes it`);
    expect(store.prepare<[string], string>("SELECT payload_json FROM events WHERE kind = ?").pluck().get(RUN_STEP_LOOP_EVENT)).toContain('"card":"raised"');
    // The Manager's stop wake for 611 states it from the kernel's records.
    expect(sessionWorkFacts(store, 611, procs).join("\n")).toContain("The kernel did not wake the coordinator for step");
    // The gateway shows it as its own kind: Resume it / Leave it.
    expect(cardKindOf({ payload: JSON.parse(card.payload_json), requesting_session: null }, "tool")).toBe("run_step_loop");
  });

  it("a later failure of the same chain (a watchdog's coordinator, an hour on) wakes nothing and asks nothing more", async () => {
    await liveThree();
    stepOf(615, at(60), 1, "wave-build: refused — same");
    const out = await check(at(61));
    expect(out.map((o) => o.settled)).toEqual(["looped"]);
    expect(loopCards()).toHaveLength(1);
    expect(store.prepare<[], string>("SELECT payload_json FROM events WHERE kind = 'run_step_loop' ORDER BY id DESC LIMIT 1").pluck().get()).toContain('"card":"pending"');
  });

  it("the second shape (09:19Z, 09:20Z): an hour-long `--resolved` build, then a plain one, with a watchdog wake and the owner's no on its card between, still chain", async () => {
    await liveThree();
    // 08:15: the watchdog's wake (a timer) and its own card; 09:16 the owner leaves that card (no wake follows).
    store.prepare("INSERT INTO events (at, kind, actor, payload_json) VALUES (?, 'coordinator_wake', 'kernel', ?)").run(at(27).toISOString(), JSON.stringify({ lane_run: run.id, parent_run_id: RUN, keys: ["state L17 awaiting_merge"], queue_id: 996, joined: false, by: "watchdog" }));
    store.prepare("INSERT INTO events (at, kind, actor, payload_json) VALUES (?, 'lane_watchdog_settled', 'kernel', ?)").run(at(88).toISOString(), JSON.stringify({ approval_id: 194, lane_run: run.id, outcome: "left", decided_by: "owner" }));
    stepOf(615, at(29), 2, "wave-build: STOPPED — local CI failed (exit 1: ci-local: …)", `bash /lw/18.21.0/scripts/automate-wave.sh wave-build ${checkout}/.supervisor/automate/${RUN}.md --wave-branch wave/${RUN}-w1 --resolved`);
    expect((await check(at(91))).map((o) => o.settled)).toEqual(["looped"]);
    stepOf(617, at(92), 2, "wave-build: STOPPED — conflict merging L17 (PR #1195) …");
    expect((await check(at(92.5))).map((o) => o.settled)).toEqual(["looped"]);
    expect(store.prepare<[], number>("SELECT COUNT(*) FROM events WHERE kind = 'coordinator_wake' AND json_extract(payload_json, '$.by') = 'run_step'").pluck().get()).toBe(2);
    expect(loopCards()).toHaveLength(1);
    expect(loopCards()[0]?.status).toBe("pending");
  });
});

describe("the owner's answer", () => {
  it("Resume it: one coordinator wake; the yes is progress, so the next failure wakes again", async () => {
    await liveThree();
    const card = loopCards()[0] as { id: number };
    decideApproval(store, { id: card.id, decision: "once", by: "owner" }, at(10));
    await check(at(10.25));
    const wakes = store.prepare<[], string>("SELECT payload_json FROM events WHERE kind = 'coordinator_wake' ORDER BY id").pluck().all();
    expect(wakes).toHaveLength(3);
    expect(wakes[2]).toContain('"by":"step_loop_card"');
    expect(store.prepare<[], string>("SELECT payload_json FROM events WHERE kind = 'run_step_loop_settled'").pluck().get()).toContain('"outcome":"woke"');
    deliver();
    stepOf(615, at(12), 1, "wave-build: refused — again");
    expect((await check(at(12.5))).map((o) => o.settled)).toEqual(["woke"]);
  });

  it("Leave it: nothing is woken, and later failures of the chain ask nothing more", async () => {
    await liveThree();
    const card = loopCards()[0] as { id: number };
    decideApproval(store, { id: card.id, decision: "deny", by: "owner" }, at(10));
    await check(at(10.25));
    expect(store.prepare<[], string>("SELECT payload_json FROM events WHERE kind = 'run_step_loop_settled'").pluck().get()).toContain('"outcome":"left"');
    expect(store.prepare<[], number>("SELECT COUNT(*) FROM events WHERE kind = 'coordinator_wake'").pluck().get()).toBe(2);
    stepOf(615, at(30), 1, "wave-build: refused — again");
    expect((await check(at(30.5))).map((o) => o.settled)).toEqual(["looped"]);
    expect(loopCards()).toHaveLength(1);
  });
});

describe("what breaks a chain", () => {
  it("a lane event D63 saw between two failures: the third failure is a first again, and wakes", async () => {
    stepOf(607, at(0), 1, LIVE_ENDS[0].line);
    await check(at(0.5));
    deliver();
    stepOf(609, at(2), 2, LIVE_ENDS[1].line);
    await check(at(2.5));
    deliver();
    store.prepare("INSERT INTO events (at, kind, actor, payload_json) VALUES (?, 'coordinator_wake', 'kernel', ?)").run(at(3).toISOString(), JSON.stringify({ lane_run: run.id, parent_run_id: RUN, keys: ["wave https://github.com/x/y/pull/1 merged"], queue_id: 999, joined: true }));
    stepOf(611, at(4), 1, LIVE_ENDS[2].line);
    expect((await check(at(4.5))).map((o) => o.settled)).toEqual(["woke"]);
  });

  it("the owner's reply to the run between two failures breaks it too", async () => {
    stepOf(607, at(0), 1, "a");
    await check(at(0.5));
    deliver();
    stepOf(609, at(2), 1, "b");
    await check(at(2.5));
    deliver();
    store.prepare("INSERT INTO events (at, kind, actor, payload_json) VALUES (?, 'run_reply_sent', 'api', ?)").run(at(3).toISOString(), JSON.stringify({ run_id: RUN, checkout, queue_id: 998, chars: 10 }));
    stepOf(611, at(4), 1, "c");
    expect((await check(at(4.5))).map((o) => o.settled)).toEqual(["woke"]);
  });

  it("a step that ends well, or another step between, breaks it; a watchdog's wake alone does not", async () => {
    stepOf(607, at(0), 1, "a");
    await check(at(0.5));
    deliver();
    stepOf(608, at(1), 0, "lane-wait: L16 ready", `bash /lw/scripts/automate-lanes.sh lane-wait ${RUN}`);
    await check(at(1.5));
    deliver();
    stepOf(609, at(2), 1, "b");
    await check(at(2.5));
    deliver();
    // A watchdog wake is a timer, not news.
    store.prepare("INSERT INTO events (at, kind, actor, payload_json) VALUES (?, 'coordinator_wake', 'kernel', ?)").run(at(3).toISOString(), JSON.stringify({ lane_run: run.id, parent_run_id: RUN, keys: ["state L16 awaiting_merge"], queue_id: 997, joined: false, by: "watchdog" }));
    stepOf(611, at(4), 1, "c");
    expect((await check(at(4.5))).map((o) => o.settled)).toEqual(["woke"]);
    deliver();
    stepOf(613, at(6), 1, "d");
    expect((await check(at(6.5))).map((o) => o.settled)).toEqual(["looped"]);
  });

  it("no time window: three failures hours apart are still a loop", async () => {
    for (const [i, s] of [607, 609, 611].entries()) {
      stepOf(s, at(i * 180), 1, `refused ${i}`);
      await check(at(i * 180 + 1));
      deliver();
    }
    expect(store.prepare<[], number>("SELECT COUNT(*) FROM events WHERE kind = 'coordinator_wake'").pluck().get()).toBe(2);
    expect(loopCards()).toHaveLength(1);
  });

  it("a died step (no exit status) counts as a failure", async () => {
    const out: RunStepOutcome[] = [];
    for (const [i, s] of [607, 609, 611].entries()) {
      stepOf(s, at(i * 2), null, "[killed]");
      out.push(...(await check(at(i * 2 + 0.5))));
      deliver();
    }
    expect(out.map((o) => [o.ended, o.settled])).toEqual([["died", "woke"], ["died", "woke"], ["died", "looped"]]);
  });

  it("a pending card is withdrawn when the chain is broken: a lane event after it", async () => {
    await liveThree();
    store.prepare("INSERT INTO events (at, kind, actor, payload_json) VALUES (?, 'lane_answered', 'kernel', ?)").run(at(20).toISOString(), JSON.stringify({ by: "owner", lane_run: run.id, parent_run_id: RUN, lane: "L17" }));
    await check(at(21));
    expect(loopCards()[0]?.status).toBe("denied");
    expect(store.prepare<[], string>("SELECT payload_json FROM events WHERE kind = 'run_step_loop_settled'").pluck().get()).toContain('"outcome":"withdrawn"');
  });

  it("stepKind is the script and its subcommand, whatever the install path or arguments", () => {
    expect(stepKind("bash /a/18.20.0/scripts/automate-wave.sh wave-build /abs/run.md")).toBe("automate-wave.sh wave-build");
    expect(stepKind("bash /b/18.21.0/scripts/automate-wave.sh wave-build rel.md --wave-branch w1 --resolved")).toBe("automate-wave.sh wave-build");
  });
});
