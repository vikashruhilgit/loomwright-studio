// D95: a run session's long step is a kernel-owned detached process, not a background task of the LLM session.
//
// Live case, run automate-2026-12-09-005520 (2026-12-14/15, read from the owner's studio.db, read-only): lw-manager
// session 602 ran `automate-wave.sh wave-build` with `run_in_background: true` (session_output seq 49-51, task
// b4zcgplkx); the kernel held its input (`session_input_held`, ceiling 7 200 000 ms); the Mac slept 17:25Z-02:27Z; the
// ceiling released at 02:27:20Z (due 19:02Z, its timer fired at the wake) and the CLI killed wave-build mid local CI
// (output ends `[killed]`). Manager session 604 read 602's last words, "wave-build is running", under the kernel's own
// "This run is not stalled" line, and ended its turn. L16 and L17 sat `awaiting_merge` with no wave PR, a state no
// watchdog key covered. Never a real Loomwright, lane, model or GitHub; the run-step lifecycle tests run real `bash`.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { HookCallback, HookInput, SDKMessage } from "@anthropic-ai/claude-agent-sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agentSettingsPath } from "../src/agents/index.js";
import { AUTOMATE_PARALLEL_RUN_POLICY, AUTOMATE_RUN_KEY } from "../src/automate/launch.js";
import { queuedRuns } from "../src/automate/run-queue.js";
import { resumeComing } from "../src/loomwright/coordinator-wake.js";
import type { CoordinatorWakeDeps, WakeDoc } from "../src/loomwright/coordinator-wake.js";
import { openWaits, waitKeysOf, watchLanes } from "../src/loomwright/lane-watchdog.js";
import { openLaneRuns } from "../src/loomwright/lane-watch.js";
import type { LaneRunRow } from "../src/loomwright/lane-watch.js";
import { stallBlock } from "../src/loomwright/run-stall.js";
import {
  RUN_STEP_ENDED_EVENT,
  RUN_STEP_KILL_INCOMPLETE_EVENT,
  RUN_STEP_SETTLED_EVENT,
  checkRunSteps,
  RUN_STEP_KEEP_DAYS,
  openRunStepsOf,
  sessionWorkFacts,
  startRunStep,
  sweepRunStepFolders,
} from "../src/sessions/run-steps.js";
import type { RunStepProcs } from "../src/sessions/run-steps.js";
import { enqueueEvent } from "../src/loop/index.js";
import { SYSTEM_WAKE_EVENT, detectSystemWake, resetSystemWake } from "../src/loop/system-wake.js";
import { SessionManager } from "../src/sessions/index.js";
import { isProcessGroupAlive, killGroupUntilGone, spawnDetachedToFd } from "../src/sessions/spawner.js";
import type { CancelTimer } from "../src/sessions/index.js";
import { AWAKE_CHECK_MS } from "../src/sessions/manager.js";
import { Store } from "../src/store/index.js";
import { makeCheckout } from "./fixtures/loomwright-run-files/harness.js";
import { fakeMsg, fakeSessions, flush, makePluginDir, startParams, stubProvider } from "./session-fakes.js";
import type { FakeCall } from "./session-fakes.js";

const RUN = "automate-2026-12-09-005520";
const COORD = 602;
const T0 = new Date("2026-12-14T17:01:59.556Z");
const at = (minutes: number): Date => new Date(T0.getTime() + minutes * 60_000);

let tmp: string;
let store: Store;
let checkout: string;
const sessionStatus = new Map<number, string>();

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-d95-"));
  const dataDir = join(tmp, "data");
  store = new Store({ dataDir });
  checkout = makeCheckout(tmp, "loomwright");
  const file = agentSettingsPath(dataDir, "lw-manager");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ model: "claude-sonnet-5-5", permission_mode: "default", tool_policy: { allowedTools: ["Read"], allowedBashPrefixes: [] }, workspaces: [checkout] }));
  store.prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES ('lw-manager', 'Manager', 'crab', 'crew-teal', 'active', 'owner', '{}')").run();
  sessionStatus.clear();
  resetSystemWake(store);
  const dir = join(checkout, ".supervisor", "automate");
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${RUN}.md`), `# Automate Run: ${RUN} — all open backlog items (parallel 3)\n## Status: running\n## Run Config\n- mode: safe | limit: 43\n- parallel: 3\n## Current\n- item: null | status: null | pr: null | branch: null\n- pause_reason: null\n`);
});

afterEach(async () => {
  for (const pgid of spawnedGroups.splice(0)) await killGroupUntilGone(pgid);
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

/** Session 602 as the kernel started it: a resume of the run, its launch recorded, linked to the run's lanes. */
function coordinator(status = "running", reason = "result_success"): LaneRunRow {
  const run = { kind: "resume", run_id: RUN, repo: "vikashruhilgit/loomwright", checkout };
  const q = enqueueEvent(store, { kind: "message", payload: { agent: "lw-manager", [AUTOMATE_RUN_KEY]: run } }, at(-3)).id;
  store.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(q);
  store.prepare("INSERT INTO sessions (id, agent, status, cwd, started_at, ended_at) VALUES (?, 'lw-manager', ?, ?, ?, ?)").run(COORD, status, checkout, at(-3).toISOString(), status === "running" ? null : at(0).toISOString());
  store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: COORD }));
  if (status !== "running") store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'session_status', 'kernel', ?, ?)").run(at(0).toISOString(), COORD, JSON.stringify({ from: "running", to: status, reason }));
  sessionStatus.set(COORD, status);
  store.prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, 'lw-manager', 'x', ?)").run(checkout, RUN, COORD, at(-3).toISOString());
  return openLaneRuns(store)[0] as LaneRunRow;
}

function endCoordinator(status = "completed", reason = "result_success", when = at(0)): void {
  store.prepare("UPDATE sessions SET status = ?, ended_at = ? WHERE id = ?").run(status, when.toISOString(), COORD);
  store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'session_status', 'kernel', ?, ?)").run(when.toISOString(), COORD, JSON.stringify({ from: "running", to: status, reason }));
  sessionStatus.set(COORD, status);
}

const wakeDeps = (now: Date, over: Partial<CoordinatorWakeDeps> = {}): CoordinatorWakeDeps => ({
  installOf: () => join(tmp, "lw"),
  getSession: (id) => (sessionStatus.has(id) ? { status: sessionStatus.get(id) as string } : undefined),
  now: () => now,
  killSwitchEngaged: () => false,
  holderAlive: () => true,
  ...over,
});

/** The live run's `lane-status --json` after L18 was deferred (read 2026-12-15): L16 and L17 converted, no wave PR. */
const liveDoc = (extraWave?: WakeDoc["waves"][number]): WakeDoc => ({
  run_status: "running",
  lanes: [
    ...["L13", "L14", "L15"].map((lane) => ({ lane, state: "removed" })),
    { lane: "L16", state: "awaiting_merge" },
    { lane: "L17", state: "awaiting_merge" },
    { lane: "L18", state: "abandoned" },
  ],
  waves: [{ pr: "https://github.com/vikashruhilgit/loomwright/pull/1192", state: "merged", lanes: ["L13", "L14", "L15"] }, ...(extraWave === undefined ? [] : [extraWave])],
});

/**
 * Step processes for the settle tests: each spawn is a real `sleep` in a group of its own (so the kernel's own
 * liveness read, which `resumeComing`, the watchdog and the stall net use, sees it), killed by `die`.
 * Only the leader read is faked, so a test needs no `ps`.
 */
const spawnedGroups: number[] = [];
function fakeProcs() {
  const killed: number[] = [];
  const procs: RunStepProcs = {
    spawnDetached: (_args, cwd, _env, outFd) => {
      const pgid = spawnDetachedToFd("/bin/sleep", ["600"], cwd, { PATH: "/usr/bin:/bin" }, outFd);
      spawnedGroups.push(pgid);
      return pgid;
    },
    readLeader: async () => ({ status: "present", command: "/bin/sleep", startedAtMs: Date.parse("2026-12-14T17:01:56.000Z") }),
    isGroupAlive: isProcessGroupAlive,
    killGroup: async (pgid) => {
      killed.push(pgid);
      return killGroupUntilGone(pgid);
    },
  };
  /** The group dies (as 602's wave-build did) and is reaped. */
  const die = async (pgid: number): Promise<void> => {
    await killGroupUntilGone(pgid);
    await vi.waitFor(() => expect(isProcessGroupAlive(pgid)).toBe(false), { timeout: 5_000 });
  };
  return { procs, killed, die };
}

const WAVE_BUILD = (lw: string): string => `bash ${lw}/scripts/automate-wave.sh wave-build ${checkout}/.supervisor/automate/${RUN}.md`;

describe("root cause 1: the gate hands a run session's background command to the kernel, never to the CLI", () => {
  async function liveCoordinator(runSteps?: ConstructorParameters<typeof SessionManager>[0]["runSteps"]) {
    const lw = makePluginDir(tmp);
    for (const name of AUTOMATE_PARALLEL_RUN_POLICY.loomwrightScripts ?? []) {
      mkdirSync(dirname(join(lw, "scripts", name)), { recursive: true });
      writeFileSync(join(lw, "scripts", name), "#!/bin/bash\n");
    }
    const fakes = fakeSessions();
    const manager = new SessionManager(
      { store, authProvider: stubProvider(), loomwrightPath: lw, stopGraceMs: 10, baseEnv: { PATH: "/usr/bin" }, ...(runSteps === undefined ? {} : { runSteps }) },
      { ...fakes.deps, homeDir: join(tmp, "home") },
    );
    const handle = await manager.startSession(startParams(checkout, { agent: "lw-manager", policy: { ...AUTOMATE_PARALLEL_RUN_POLICY, loomwrightRunId: RUN }, closeInputOnResult: false }));
    const call = fakes.calls[0] as FakeCall;
    const hook = call.options.hooks?.PreToolUse?.[0]?.hooks[0] as HookCallback;
    const gate = async (command: string, background: boolean) => {
      const input = { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command, timeout: 600000, ...(background ? { run_in_background: true } : {}) }, tool_use_id: "toolu_015K2UQnBRBaFh6tnCc7JQDB", session_id: "s", transcript_path: "/dev/null", cwd: checkout } as unknown as HookInput;
      return ((await hook(input, "toolu_015K2UQnBRBaFh6tnCc7JQDB", { signal: new AbortController().signal })) as { hookSpecificOutput: { permissionDecision: string; permissionDecisionReason: string } }).hookSpecificOutput;
    };
    return { lw, gate, handle, call };
  }

  it("602's own call (seq 49: wave-build, run_in_background) is started by the kernel and denied kernel_step to the session", async () => {
    const seen: { sessionId: number; command: string; cwd: string; env: Record<string, string | undefined> }[] = [];
    const { lw, gate, handle } = await liveCoordinator(async (request) => {
      seen.push({ ...request, env: request.env as Record<string, string | undefined> });
      return { step: "s1", denyText: "kernel_step: the kernel runs this command itself as run step s1" };
    });
    const out = await gate(WAVE_BUILD(lw), true);
    // Before D95 this was `allow`: the CLI ran wave-build as the session's own background task, and it died with it.
    expect(out.permissionDecision).toBe("deny");
    expect(out.permissionDecisionReason).toContain("run step s1");
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ sessionId: handle.id, command: WAVE_BUILD(lw), cwd: checkout });
    // The session's own launch env: the provider's key and the Loomwright host switch, as the CLI's Bash would have had.
    expect(seen[0]?.env.ANTHROPIC_API_KEY).toBe("sk-ant-test-secret-value");
    const decision = store.prepare<[number], string>("SELECT payload_json FROM events WHERE session_id = ? AND kind = 'tool_decision' ORDER BY id DESC LIMIT 1").pluck().get(handle.id) as string;
    expect(JSON.parse(decision)).toMatchObject({ decision: "deny", reason: "kernel_step" });
  });

  it("a foreground call, and any background call when no starter is wired, still go to the CLI as before", async () => {
    const calls: string[] = [];
    const a = await liveCoordinator(async (request) => {
      calls.push(request.command);
      return { step: "x", denyText: "x" };
    });
    expect((await a.gate(WAVE_BUILD(a.lw), false)).permissionDecision).toBe("allow");
    expect(calls).toEqual([]);
  });

  it("the lane sampler stays the session's own (it must end with its coordinator): never a kernel step", async () => {
    const calls: string[] = [];
    const { lw, gate } = await liveCoordinator(async (request) => {
      calls.push(request.command);
      return { step: "x", denyText: "x" };
    });
    await gate(`bash ${lw}/scripts/lane-sampler.sh --parent-run-id ${RUN} --parent-pid 4242`, true);
    expect(calls).toEqual([]);
  });

  it("a starter that throws denies the call as a gate error: nothing runs anywhere", async () => {
    const { lw, gate } = await liveCoordinator(async () => {
      throw new Error("disk full");
    });
    const out = await gate(WAVE_BUILD(lw), true);
    expect(out).toMatchObject({ permissionDecision: "deny", permissionDecisionReason: expect.stringContaining("kernel_gate_error") });
  });
});

describe("a kernel step is detached and durable: real bash, its own group, its status on disk", () => {
  it("runs to its end outside any session, writes its exit status, and is recorded exited with its last line", async () => {
    coordinator();
    const marker = await startRunStep(store, { sessionId: COORD, command: "sleep 0.3; echo 'wave-build: opened — https://example.test/pull/1'", cwd: checkout, env: { PATH: "/usr/bin:/bin" } }, at(0));
    expect(marker).toMatchObject({ session: COORD, run_id: RUN, pgid: marker.pid });
    expect(existsSync(join(store.dataDir, "run-steps", `step-${marker.step}`, "marker.json"))).toBe(true);
    // Its own process group (setsid), so no session's group kill reaches it.
    expect(() => process.kill(-marker.pgid, 0)).not.toThrow();
    expect(openRunStepsOf(store, checkout, RUN).map((s) => s.step)).toEqual([marker.step]);
    await vi.waitFor(() => expect(existsSync(marker.exit)).toBe(true), { timeout: 5_000 });
    expect(readFileSync(marker.exit, "utf8").trim()).toBe("0");
    const out = await checkRunSteps(store, { now: () => at(1), getSession: (id) => (sessionStatus.has(id) ? { status: sessionStatus.get(id) as string } : undefined), killSwitchEngaged: () => false });
    expect(out[0]).toMatchObject({ step: marker.step, ended: "exited" });
    const ended = JSON.parse(store.prepare<[string], string>("SELECT payload_json FROM events WHERE kind = ?").pluck().get(RUN_STEP_ENDED_EVENT) as string) as Record<string, unknown>;
    expect(ended).toMatchObject({ outcome: "exited", code: 0, last_line: "wave-build: opened — https://example.test/pull/1" });
    expect(openRunStepsOf(store, checkout, RUN)).toEqual([]);
  });

  it("a step whose group is killed before it writes a status is recorded died (the [killed] of 602's wave-build)", async () => {
    coordinator();
    const marker = await startRunStep(store, { sessionId: COORD, command: "echo 'wave-build: merge — L17'; sleep 30", cwd: checkout, env: { PATH: "/usr/bin:/bin" } }, at(0));
    await vi.waitFor(() => expect(readFileSync(marker.output, "utf8")).toContain("merge — L17"));
    process.kill(-marker.pgid, "SIGKILL");
    // Gone, not only unsignalable: a zombie the parent has not reaped yet answers EPERM (it reads alive, as it should).
    await vi.waitFor(() => expect(isProcessGroupAlive(marker.pgid)).toBe(false), { timeout: 5_000 });
    const out = await checkRunSteps(store, { now: () => at(1), getSession: () => ({ status: "running" }), killSwitchEngaged: () => false });
    expect(out[0]).toMatchObject({ ended: "died" });
    expect(existsSync(marker.exit)).toBe(false);
  });
});

describe("a step's end is acted on once: the coordinator is woken, or the owner told", () => {
  it("602's case: wave-build dies after its session ended; the kernel queues one resume of the coordinator", async () => {
    const run = coordinator();
    const { procs, die } = fakeProcs();
    const marker = await startRunStep(store, { sessionId: COORD, command: "wave-build", cwd: checkout, env: {} }, at(0), procs);
    endCoordinator();
    const deps = { now: () => at(30), getSession: wakeDeps(at(30)).getSession, killSwitchEngaged: () => false, procs };
    // Running: nothing recorded, and the run reads as having something coming (never "stalled" from words).
    expect(await checkRunSteps(store, deps)).toEqual([]);
    expect(resumeComing(store, checkout, RUN)).toBe(`kernel_step_live: step ${marker.step} (pid ${marker.pid})`);
    await die(marker.pgid);
    const out = await checkRunSteps(store, deps);
    expect(out).toEqual([{ step: marker.step, ended: "died", settled: "woke", queue_id: expect.any(Number) }]);
    expect(queuedRuns(store)).toHaveLength(1);
    expect(store.prepare<[], string>("SELECT payload_json FROM events WHERE kind = 'coordinator_wake'").pluck().get()).toContain('"by":"run_step"');
    // Once: a later pass does nothing more for it.
    expect(await checkRunSteps(store, deps)).toEqual([]);
    expect(run.parent_run_id).toBe(RUN);
  });

  it("a step that ends while its coordinator is still live waits for the turn to end, then wakes it", async () => {
    coordinator();
    const { procs, die } = fakeProcs();
    const marker = await startRunStep(store, { sessionId: COORD, command: "wave-build", cwd: checkout, env: {} }, at(0), procs);
    await die(marker.pgid);
    const deps = { now: () => at(1), getSession: wakeDeps(at(1)).getSession, killSwitchEngaged: () => false, procs };
    expect(await checkRunSteps(store, deps)).toEqual([{ step: marker.step, ended: "died", settled: "waiting", why: "coordinator_live" }]);
    expect(queuedRuns(store)).toHaveLength(0);
    endCoordinator();
    expect(await checkRunSteps(store, deps)).toEqual([{ step: marker.step, settled: "woke", queue_id: expect.any(Number) }]);
  });

  it("a step's folder goes 14 days after its end, never while its run or a process of it is live (D322)", async () => {
    const run = coordinator("completed");
    const { procs, die } = fakeProcs();
    const m = await startRunStep(store, { sessionId: COORD, command: "sleep 600", cwd: checkout, env: {} }, at(0), procs);
    const dir = dirname(m.output);
    const stray = join(dirname(dir), "step-20261201T000000000Z-abcdef");
    mkdirSync(stray);
    const late = at((RUN_STEP_KEEP_DAYS + 1) * 1440);
    expect(await sweepRunStepFolders(store, late, procs)).toEqual([]); // still running
    await die(m.pgid);
    await checkRunSteps(store, { now: () => at(1), getSession: wakeDeps(at(1)).getSession, killSwitchEngaged: () => false, procs });
    if (store.prepare("SELECT COUNT(*) FROM events WHERE kind = ?").pluck().get(RUN_STEP_SETTLED_EVENT) === 0) store.prepare("INSERT INTO events (at, kind, actor, payload_json) VALUES (?, ?, 'kernel', ?)").run(at(1).toISOString(), RUN_STEP_SETTLED_EVENT, JSON.stringify({ step: m.step, settled: "woke" }));
    expect(await sweepRunStepFolders(store, late, procs)).toEqual([]); // its run is open
    store.prepare("UPDATE lane_runs SET settled_at = ? WHERE id = ?").run(at(2).toISOString(), run.id);
    expect(await sweepRunStepFolders(store, at(RUN_STEP_KEEP_DAYS * 1440), procs)).toEqual([]); // a minute early
    expect(await sweepRunStepFolders(store, late, { isGroupAlive: () => true })).toEqual([]); // a process of its group lives
    expect(existsSync(dir)).toBe(true);
    expect(await sweepRunStepFolders(store, late, procs)).toEqual([m.step]);
    expect([existsSync(dir), existsSync(stray)]).toEqual([false, true]);
    expect(await sweepRunStepFolders(store, late, procs)).toEqual([]);
  });

  it("the owner's Stop of the session that started it kills its step (the owner's intent before it left the session)", async () => {
    coordinator();
    const { procs, killed } = fakeProcs();
    const marker = await startRunStep(store, { sessionId: COORD, command: "wave-build", cwd: checkout, env: {} }, at(0), procs);
    endCoordinator("stopped", "owner_stop");
    const out = await checkRunSteps(store, { now: () => at(1), getSession: wakeDeps(at(1)).getSession, killSwitchEngaged: () => false, procs });
    expect(killed).toEqual([marker.pgid]);
    expect(out[0]).toMatchObject({ ended: "killed", settled: "told_owner" });
    expect(queuedRuns(store)).toHaveLength(0);
  });

  it("the kill switch kills every live step", async () => {
    coordinator();
    const { procs, killed } = fakeProcs();
    const marker = await startRunStep(store, { sessionId: COORD, command: "wave-build", cwd: checkout, env: {} }, at(0), procs);
    await checkRunSteps(store, { now: () => at(1), getSession: wakeDeps(at(1)).getSession, killSwitchEngaged: () => true, procs });
    expect(killed).toEqual([marker.pgid]);
  });

  it("a kill that leaves the group running is recorded incomplete once and retried; the step is killed only once its group is gone", async () => {
    coordinator();
    const { procs } = fakeProcs();
    let failKills = 2;
    const attempts: number[] = [];
    const stubborn: RunStepProcs = {
      ...procs,
      killGroup: async (pgid) => {
        attempts.push(pgid);
        if (failKills > 0) {
          failKills -= 1;
          return false;
        }
        return procs.killGroup(pgid);
      },
    };
    const marker = await startRunStep(store, { sessionId: COORD, command: "wave-build", cwd: checkout, env: {} }, at(0), stubborn);
    const deps = { now: () => at(1), getSession: wakeDeps(at(1)).getSession, killSwitchEngaged: () => true, procs: stubborn };
    expect(await checkRunSteps(store, deps)).toEqual([{ step: marker.step, why: "kill_incomplete" }]);
    expect(await checkRunSteps(store, deps)).toEqual([{ step: marker.step, why: "kill_incomplete" }]);
    const count = (kind: string): number => store.prepare<[string], number>("SELECT COUNT(*) FROM events WHERE kind = ?").pluck().get(kind) as number;
    expect(count(RUN_STEP_KILL_INCOMPLETE_EVENT)).toBe(1);
    expect(count(RUN_STEP_ENDED_EVENT)).toBe(0);
    expect(openRunStepsOf(store, checkout, RUN).map((s) => s.step)).toEqual([marker.step]);
    const out = await checkRunSteps(store, deps);
    expect(out[0]).toMatchObject({ step: marker.step, ended: "killed" });
    expect(attempts).toEqual([marker.pgid, marker.pgid, marker.pgid]);
    expect(count(RUN_STEP_ENDED_EVENT)).toBe(1);
  });

  it("Manual mode (nothing may wake the coordinator): the owner gets a notification naming the step and why", async () => {
    coordinator();
    store.prepare("INSERT INTO saved_workspaces (id, path, repo, added_at, last_used_at) VALUES (3, ?, 'o/r', 't', 't')").run(checkout);
    store.prepare("INSERT INTO loomwright_action_modes (workspace_id, action, mode, set_at, set_by) VALUES (3, 'automate', 'manual', ?, 'owner')").run(T0.toISOString());
    const { procs, die } = fakeProcs();
    const marker = await startRunStep(store, { sessionId: COORD, command: `bash /x/scripts/automate-wave.sh wave-build /y/${RUN}.md`, cwd: checkout, env: {} }, at(0), procs);
    endCoordinator();
    await die(marker.pgid);
    const out = await checkRunSteps(store, { now: () => at(30), getSession: wakeDeps(at(30)).getSession, killSwitchEngaged: () => false, procs, wokeFromSleep: { from: "2026-12-14T17:26:11.000Z", to: "2026-12-15T02:27:05.000Z" } });
    expect(out[0]).toMatchObject({ settled: "told_owner", why: "automate_mode_manual" });
    const n = store.prepare<[], { title: string; body: string }>("SELECT title, body FROM notifications ORDER BY id DESC LIMIT 1").get();
    expect(n?.title).toBe("Run step died: automate-wave.sh wave-build");
    expect(n?.body).toContain("found after the computer slept from 2026-12-14T17:26:11.000Z to 2026-12-15T02:27:05.000Z");
    expect(store.prepare<[string], number>("SELECT COUNT(*) FROM events WHERE kind = ?").pluck().get(RUN_STEP_SETTLED_EVENT)).toBe(1);
  });
});

describe("root cause 3: a converted lane with no wave PR and no live build is a wait the watchdog keeps moving", () => {
  it("the live doc: L16 and L17 awaiting_merge, listed by no wave, are waits; a wave that lists them ends them", () => {
    // Before D95 this was []: awaiting_merge is quiet for D63, and nothing ever moved the lanes.
    expect(waitKeysOf(liveDoc())).toEqual(["state L16 awaiting_merge", "state L17 awaiting_merge"]);
    expect(waitKeysOf(liveDoc({ pr: "https://github.com/vikashruhilgit/loomwright/pull/1199", state: "open", lanes: ["L16", "L17"] }))).toEqual([]);
    // A Loomwright that lists no lanes for a wave can't tell an unbuilt lane apart: no key (fails toward the old read).
    expect(waitKeysOf({ ...liveDoc(), waves: [{ pr: "p", state: "merged", lanes: [] }] })).toEqual([]);
  });

  it("the live case exactly (the build died inside the session, no kernel step): one period later the coordinator is woken", () => {
    const run = coordinator();
    endCoordinator();
    watchLanes(store, run, liveDoc(), wakeDeps(at(1)));
    expect([...openWaits(store, run.id).keys()]).toEqual(["state L16 awaiting_merge", "state L17 awaiting_merge"]);
    expect(watchLanes(store, run, liveDoc(), wakeDeps(at(15)))).toEqual([]);
    // 602 ended at 17:01:59Z (here at(0)); before D95 nothing moved the run until the owner looked, nine hours later.
    const steps = watchLanes(store, run, liveDoc(), wakeDeps(at(21)));
    expect(steps.map((s) => [s.key, s.step])).toEqual([["state L16 awaiting_merge", "wake"]]);
    expect(queuedRuns(store)).toHaveLength(1);
  });

  it("a live build step is something coming: it holds the watchdog and the stall net, however long it runs", async () => {
    const run = coordinator();
    endCoordinator();
    const { procs } = fakeProcs();
    await startRunStep(store, { sessionId: COORD, command: "wave-build", cwd: checkout, env: {} }, at(0), procs);
    watchLanes(store, run, liveDoc(), wakeDeps(at(1)));
    expect(watchLanes(store, run, liveDoc(), wakeDeps(at(90)))).toEqual([]);
    expect(queuedRuns(store)).toHaveLength(0);
    expect(stallBlock(store, run, { run_status: "running", lanes: [{ lane: "L16", state: "removed" }], waves: [] }, wakeDeps(at(90)))).toMatch(/^kernel_step_live: step /);
  });
});

describe("root cause 2: the Manager's stop wake states what runs from the kernel's records, never from the session's words", () => {
  it("602's events: held input released at the ceiling reads as its background work ended, whatever its last words say", () => {
    store.prepare("INSERT INTO sessions (id, agent, status, cwd) VALUES (?, 'lw-manager', 'completed', ?)").run(COORD, checkout);
    const ev = (when: string, kind: string, payload: unknown): void => {
      store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, ?, 'kernel', ?, ?)").run(when, kind, COORD, JSON.stringify(payload));
    };
    ev("2026-12-14T17:01:59.556Z", "session_input_held", { tasks: ["b4zcgplkx"], ceiling_ms: 7_200_000 });
    ev("2026-12-15T02:27:20.021Z", "session_input_released", { reason: "ceiling", tasks: ["b4zcgplkx"] });
    expect(sessionWorkFacts(store, COORD)).toEqual([
      "Session 602 left background work running when its turn ended (tasks b4zcgplkx); the kernel closed its input at the hold's ceiling, which makes the CLI end that work. Nothing it started in the background runs now.",
    ]);
  });

  it("a session's kernel step is named with its state from the process group", async () => {
    coordinator();
    const { procs, die } = fakeProcs();
    const marker = await startRunStep(store, { sessionId: COORD, command: "bash /x/scripts/automate-wave.sh wave-build /y", cwd: checkout, env: {} }, at(0), procs);
    expect(sessionWorkFacts(store, COORD, procs)).toEqual([`Kernel run step ${marker.step} (automate-wave.sh wave-build) that session 602 started: running now (process group ${marker.pgid} alive).`]);
    await die(marker.pgid);
    expect(sessionWorkFacts(store, COORD, procs)[0]).toContain("its process group is gone");
  });
});

describe("root cause 5: the held-input ceiling counts awake time, so a sleep never spends it", () => {
  it("a nine-hour sleep inside the hold is recorded and not counted; the ceiling still closes after its awake time", async () => {
    let nowMs = T0.getTime();
    const timers: { fn: () => void; ms: number }[] = [];
    const schedule = (fn: () => void, ms: number): CancelTimer => {
      const t = { fn, ms };
      timers.push(t);
      return () => {
        const i = timers.indexOf(t);
        if (i >= 0) timers.splice(i, 1);
      };
    };
    const fakes = fakeSessions({ exitOnInputEnd: true });
    const manager = new SessionManager(
      { store, authProvider: stubProvider(), loomwrightPath: makePluginDir(tmp), stopGraceMs: 10, baseEnv: { PATH: "/usr/bin" }, backgroundWaitCeilingMs: 3 * AWAKE_CHECK_MS },
      { ...fakes.deps, schedule, now: () => new Date(nowMs) },
    );
    const h = await manager.startSession(startParams(tmp));
    const stream = fakes.calls[0]?.stream;
    stream?.push(fakeMsg.init(h.sdkSessionId));
    stream?.push({ type: "system", subtype: "background_tasks_changed", tasks: [{ task_id: "b4zcgplkx", task_type: "local_bash", description: "wave-build" }] } as unknown as SDKMessage);
    stream?.push({ type: "result", subtype: "success", is_error: false, result: "wave-build is running", modelUsage: {} } as unknown as SDKMessage);
    await flush();
    const fire = (): void => {
      const t = timers.find((x) => x.ms === AWAKE_CHECK_MS);
      if (t === undefined) throw new Error("no ceiling step armed");
      timers.splice(timers.indexOf(t), 1);
      t.fn();
    };
    nowMs += AWAKE_CHECK_MS;
    fire();
    // The Mac sleeps 9 hours; the timer fires at the wake (as the live one did, six seconds after).
    nowMs += 9 * 60 * 60_000;
    fire();
    await flush();
    // Before D95 one 2-hour timer had fired here and cut the work: now 2 of 3 awake minutes are spent, the input held.
    expect(manager.getSession(h.id)?.status).toBe("running");
    const slept = store.prepare<[number], string>("SELECT payload_json FROM events WHERE session_id = ? AND kind = 'session_input_hold_slept'").pluck().get(h.id) as string;
    expect(JSON.parse(slept)).toMatchObject({ slept_ms: 9 * 60 * 60_000 - AWAKE_CHECK_MS, remaining_ms: AWAKE_CHECK_MS });
    nowMs += AWAKE_CHECK_MS;
    fire();
    expect(await h.done).toBe("completed");
    // The cut is told to the owner by the kernel, never left to the session's last words.
    expect(store.prepare<[], string>("SELECT title FROM notifications ORDER BY id DESC LIMIT 1").pluck().get()).toBe(`Session ${h.id}'s background work was ended at the kernel's ceiling`);
  });
});

describe("root cause 4: a gap in the kernel's ticks (a sleep) is noticed, confirmed by the OS, and recorded", () => {
  it("the live sleep: a 9-hour gap whose OS wake falls in it is a sleep, with the OS's own times", () => {
    expect(detectSystemWake(store, new Date("2026-12-14T17:25:30.000Z"), {})).toBeUndefined();
    expect(detectSystemWake(store, new Date("2026-12-14T17:25:31.000Z"), {})).toBeUndefined();
    const os = () => ({ slept_at: "2026-12-14T17:26:11.000Z", woke_at: "2026-12-15T02:27:05.000Z" });
    const wake = detectSystemWake(store, new Date("2026-12-15T02:27:16.470Z"), { os });
    expect(wake).toEqual({ from: "2026-12-14T17:26:11.000Z", to: "2026-12-15T02:27:05.000Z", gap_ms: Date.parse("2026-12-15T02:27:16.470Z") - Date.parse("2026-12-14T17:25:31.000Z"), kind: "sleep" });
    expect(store.prepare<[string], number>("SELECT COUNT(*) FROM events WHERE kind = ?").pluck().get(SYSTEM_WAKE_EVENT)).toBe(1);
  });

  it("a gap the OS does not explain is a pause, not a claimed sleep; short gaps are nothing", () => {
    detectSystemWake(store, new Date("2026-12-14T10:00:00.000Z"), {});
    expect(detectSystemWake(store, new Date("2026-12-14T10:01:00.000Z"), {})).toBeUndefined();
    expect(detectSystemWake(store, new Date("2026-12-14T10:05:00.000Z"), { os: () => ({ slept_at: "2026-12-13T01:00:00.000Z", woke_at: "2026-12-13T02:00:00.000Z" }) })).toMatchObject({ kind: "pause", gap_ms: 240_000 });
  });
});
