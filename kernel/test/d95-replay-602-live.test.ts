// D95 done-gate: session 602's night replayed on a COPY of the owner's studio.db, through the kernel as it is now.
//
// Opt-in, never in CI: it runs only when `D95_LIVE_DB` names a backup copy of a studio.db
// (`sqlite3 -readonly ~/.loomwright-studio/studio.db ".backup <copy>"`), and refuses any path under the live data dir.
// Each case copies that backup to a temp data dir, rolls it back to a moment of the night (the copy's append-only
// trigger is dropped there, never on the live file), and replays from there. It reads the run's checkout and the active
// Loomwright install (the run file, its lock, the gate catalog), all read-only; it starts no process, Loomwright script
// or model of its own (the step's process is a fake). Results: `docs/evidence/d95-replay-602-2026-12-15.md`.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import Database from "better-sqlite3";
import { afterEach, describe, expect, it, vi } from "vitest";
import { wakeManagersOnRunEvents } from "../src/automate/run-events.js";
import { resumeComing } from "../src/loomwright/coordinator-wake.js";
import type { CoordinatorWakeDeps, WakeDoc } from "../src/loomwright/coordinator-wake.js";
import { readGateCatalog } from "../src/loomwright/gate-catalog.js";
import { openWaits, watchLanes } from "../src/loomwright/lane-watchdog.js";
import { openLaneRuns } from "../src/loomwright/lane-watch.js";
import type { LaneRunRow } from "../src/loomwright/lane-watch.js";
import { detectSystemWake } from "../src/loop/system-wake.js";
import { checkRunSteps, startRunStep } from "../src/sessions/run-steps.js";
import type { RunStepProcs } from "../src/sessions/run-steps.js";
import { isProcessGroupAlive, killGroupUntilGone, spawnDetachedToFd } from "../src/sessions/spawner.js";
import { Store } from "../src/store/index.js";

const LIVE = process.env.D95_LIVE_DB;
const RUN = "automate-2026-12-09-005520";
const CHECKOUT = join(homedir(), "studio-work", "loomwright");
/** Session 602's own call, session_output seq 49 (its `run_in_background: true` Bash call). */
const SEQ_49 = `bash ${join(homedir(), ".claude/plugins/cache/atelier/loomwright/18.20.0/scripts/automate-wave.sh")} wave-build ${CHECKOUT}/.supervisor/automate/${RUN}.md`;
/** The OS's own record of the night (`sysctl kern.sleeptime kern.waketime`, read 2026-12-15). */
const OS_SLEEP = { slept_at: "2026-12-14T17:26:11.000Z", woke_at: "2026-12-15T02:27:05.000Z" };

/** The run's `lane-status --json` (Loomwright 18.20.0, read 2026-12-15T03:59Z; unchanged since L18 was deferred at 17:01:53Z). */
const LIVE_DOC: WakeDoc = {
  run_status: "running",
  lanes: [
    ...Array.from({ length: 15 }, (_, i) => ({ lane: `L${i + 1}`, state: "removed" })),
    { lane: "L16", state: "awaiting_merge" },
    { lane: "L17", state: "awaiting_merge" },
    { lane: "L18", state: "abandoned" },
  ],
  waves: [
    { pr: "https://github.com/vikashruhilgit/loomwright/pull/1148", state: "merged", lanes: ["L1", "L2", "L3"] },
    { pr: "https://github.com/vikashruhilgit/loomwright/pull/1165", state: "merged", lanes: ["L4", "L5", "L6"] },
    { pr: "https://github.com/vikashruhilgit/loomwright/pull/1175", state: "merged", lanes: ["L7", "L8", "L9"] },
    { pr: "https://github.com/vikashruhilgit/loomwright/pull/1186", state: "merged", lanes: ["L10", "L11", "L12"] },
    { pr: "https://github.com/vikashruhilgit/loomwright/pull/1192", state: "merged", lanes: ["L13", "L14", "L15"] },
  ],
};

const dirs: string[] = [];
afterEach(async () => {
  for (const pgid of groups.splice(0)) await killGroupUntilGone(pgid);
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

/** A copy of the backup, rolled back to `at`: what the kernel had recorded at that moment, with 602 running then. */
function rolledBack(at: string, sessionStill: "running" | "as_recorded"): Store {
  if (LIVE === undefined) throw new Error("D95_LIVE_DB is unset");
  if (resolve(LIVE).startsWith(resolve(homedir(), ".loomwright-studio"))) throw new Error("D95_LIVE_DB must be a backup copy, never the live studio.db");
  const tmp = mkdtempSync(join(tmpdir(), "d95-replay-"));
  dirs.push(tmp);
  mkdirSync(join(tmp, "data"), { recursive: true });
  copyFileSync(LIVE, join(tmp, "data", "studio.db"));
  // The Manager's charter is a file beside the db (its grant decides whether the kernel wakes it at all).
  const charter = join(dirname(LIVE), "config", "agents", "lw-manager.json");
  if (existsSync(charter)) {
    mkdirSync(join(tmp, "data", "config", "agents"), { recursive: true });
    copyFileSync(charter, join(tmp, "data", "config", "agents", "lw-manager.json"));
  }
  const db = new Database(join(tmp, "data", "studio.db"));
  db.pragma("foreign_keys = OFF");
  const trigger = (db.prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'events_no_delete'").get() as { sql: string }).sql;
  db.exec(`DROP TRIGGER IF EXISTS events_no_delete;
    DELETE FROM events WHERE at > '${at}';
    DELETE FROM sessions WHERE id > 602;
    DELETE FROM event_queue WHERE enqueued_at > '${at}';
    DELETE FROM approvals WHERE requested_at > '${at}';
    DELETE FROM notifications WHERE created_at > '${at}';
    UPDATE lane_runs SET coordinator_session = 602, settled_at = NULL WHERE parent_run_id = '${RUN}';`);
  if (sessionStill === "running") db.prepare("UPDATE sessions SET status = 'running', ended_at = NULL WHERE id = 602").run();
  db.exec(trigger);
  db.close();
  return new Store({ dataDir: join(tmp, "data") });
}

function end602(store: Store, at: string): void {
  store.prepare("UPDATE sessions SET status = 'completed', ended_at = ? WHERE id = 602").run(at);
  store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'session_status', 'kernel', 602, ?)").run(at, JSON.stringify({ from: "running", to: "completed", reason: "result_success" }));
}

const deps = (store: Store, now: string): CoordinatorWakeDeps => ({
  installOf: () => undefined,
  getSession: (id) => store.prepare<[number], { status: string }>("SELECT status FROM sessions WHERE id = ?").get(id),
  now: () => new Date(now),
  killSwitchEngaged: () => false,
});

/**
 * Seq 49's build as a real live group: a `sleep` (run in the temp dir, so nothing touches the checkout), killed by
 * `exit` once the replay has written its exit status. Only the leader read is faked.
 */
const groups: number[] = [];
function procs(): { procs: RunStepProcs; exit: (pgid: number) => Promise<void> } {
  return {
    procs: {
      spawnDetached: (_args, _cwd, _env, outFd) => {
        const pgid = spawnDetachedToFd("/bin/sleep", ["600"], tmpdir(), { PATH: "/usr/bin:/bin" }, outFd);
        groups.push(pgid);
        return pgid;
      },
      readLeader: async () => ({ status: "present", command: "/bin/sleep", startedAtMs: Date.parse("2026-12-14T17:01:56.000Z") }),
      isGroupAlive: isProcessGroupAlive,
      killGroup: (pgid) => killGroupUntilGone(pgid),
    },
    exit: async (pgid) => {
      await killGroupUntilGone(pgid);
      await vi.waitFor(() => expect(isProcessGroupAlive(pgid)).toBe(false), { timeout: 5_000 });
    },
  };
}

function stopWakeText(store: Store): string {
  const raw = store.prepare<[], string>("SELECT payload_json FROM event_queue WHERE source_ref = 'lw-manager-stop:602'").pluck().get();
  if (raw === undefined) throw new Error("no stop wake for 602");
  return (JSON.parse(raw) as { text: string }).text;
}

describe.skipIf(LIVE === undefined)("D95 replay of session 602 on a copy of the owner's studio.db", () => {
  it("with D95: seq 49 is a kernel step, 602 ends, the Manager reads the step's state, the sleep is noticed, the build's end wakes the coordinator", async () => {
    const store = rolledBack("2026-12-14T17:01:55.900Z", "running");
    const run = openLaneRuns(store).find((r) => r.parent_run_id === RUN) as LaneRunRow;
    const p = procs();
    // 17:01:55.915Z: the gate hands seq 49 to the kernel (the gate itself is proven on the real hook in d95-kernel-owned-steps).
    const marker = await startRunStep(store, { sessionId: 602, command: SEQ_49, cwd: CHECKOUT, env: {} }, new Date("2026-12-14T17:01:55.915Z"), p.procs);
    expect({ run_id: marker.run_id, checkout: marker.checkout }).toEqual({ run_id: RUN, checkout: resolve(CHECKOUT) });
    // 17:01:59.556Z: its result. Its CLI holds no background task now, so the input closes and 602 ends at once.
    end602(store, "2026-12-14T17:02:00.000Z");
    expect(resumeComing(store, CHECKOUT, RUN)).toBe(`kernel_step_live: step ${marker.step} (pid ${marker.pid})`);
    // The Manager's stop wake (what 604 read, nine hours late, before D95): the kernel's facts, not 602's words.
    wakeManagersOnRunEvents(store, new Date("2026-12-14T17:02:30.000Z"), readGateCatalog());
    const text = stopWakeText(store);
    expect(text).toContain(`Kernel run step ${marker.step} (automate-wave.sh wave-build) that session 602 started: running now (process group ${marker.pgid} alive).`);
    expect(text).toContain("This run is not stalled: a kernel run step of it still runs");
    // The night: a tick at 17:25:30Z, then none until 02:27:16Z; the OS confirms the sleep.
    expect(detectSystemWake(store, new Date("2026-12-14T17:25:30.000Z"), { os: () => OS_SLEEP })).toBeUndefined();
    expect(detectSystemWake(store, new Date("2026-12-15T02:27:16.470Z"), { os: () => OS_SLEEP })).toMatchObject({ kind: "sleep", from: OS_SLEEP.slept_at, to: OS_SLEEP.woke_at });
    // The forced re-read at the wake: a detached step is not ended by a sleep (only 602's CLI ending its own task was).
    const wokeFromSleep = { from: OS_SLEEP.slept_at, to: OS_SLEEP.woke_at };
    expect(await checkRunSteps(store, { ...deps(store, "2026-12-15T02:27:17.000Z"), procs: p.procs, wokeFromSleep })).toEqual([]);
    // The watchdog holds while the build runs.
    watchLanes(store, run, LIVE_DOC, deps(store, "2026-12-15T02:27:30.000Z"));
    expect(watchLanes(store, run, LIVE_DOC, deps(store, "2026-12-15T02:50:00.000Z"))).toEqual([]);
    // The build ends (its local CI done): the kernel wakes the coordinator, which relays `wave-build: opened`.
    writeFileSync(marker.exit, "0\n");
    await p.exit(marker.pgid);
    const out = await checkRunSteps(store, { ...deps(store, "2026-12-15T02:51:00.000Z"), procs: p.procs });
    console.log(`[d95-replay] with D95: ${JSON.stringify(out)} (resumeComing now: ${String(resumeComing(store, CHECKOUT, RUN))})`);
    expect(out[0]).toMatchObject({ step: marker.step, ended: "exited" });
    expect(["woke", "joined", "waiting"]).toContain(out[0]?.settled);
  });

  it("the live case exactly (no D95 step, 602's build killed at 02:27:20Z): the Manager is told nothing runs, and the watchdog wakes the run", () => {
    // Just after 602 completed (02:27:25.654Z) and before the Manager's wake was queued (02:27:32.853Z).
    const store = rolledBack("2026-12-15T02:27:25.700Z", "as_recorded");
    const run = openLaneRuns(store).find((r) => r.parent_run_id === RUN) as LaneRunRow;
    wakeManagersOnRunEvents(store, new Date("2026-12-15T02:27:32.853Z"), readGateCatalog());
    const text = stopWakeText(store);
    console.log(`[d95-replay] the stop wake 604 would read now:\n${text.split("\n").slice(0, 16).join("\n")}`);
    expect(text).toContain("Session 602 left background work running when its turn ended (tasks b4zcgplkx); the kernel closed its input at the hold's ceiling, which makes the CLI end that work. Nothing it started in the background runs now.");
    expect(text).toContain("is not evidence that it still is");
    // The watchdog: L16 and L17 wait from the first pass; twenty minutes after 602's end, one coordinator wake.
    watchLanes(store, run, LIVE_DOC, deps(store, "2026-12-15T02:27:40.000Z"));
    expect([...openWaits(store, run.id).keys()]).toEqual(["state L16 awaiting_merge", "state L17 awaiting_merge"]);
    expect(watchLanes(store, run, LIVE_DOC, deps(store, "2026-12-15T02:40:00.000Z"))).toEqual([]);
    const steps = watchLanes(store, run, LIVE_DOC, deps(store, "2026-12-15T02:48:00.000Z"));
    console.log(`[d95-replay] watchdog at 02:48Z: ${JSON.stringify(steps)}`);
    expect(steps.length).toBeGreaterThan(0);
    expect(["wake", "card"]).toContain(steps[0]?.step);
  });
});
