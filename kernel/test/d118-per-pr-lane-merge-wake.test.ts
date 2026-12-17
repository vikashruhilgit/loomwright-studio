// D118 (item 9 of the rolling-pool plan): in per-PR mode (`wave: off`, Loomwright's lanes.md "Per-PR mode") each lane
// parks `awaiting_merge` on its own PR and there is no wave PR. When the owner merges one, `lane-status --json` reads the
// lane `merged` (status-read.sh: a parked lane's live PR MERGED) until the coordinator's `fleet-closeout` closes it out,
// and the lane's own merge watcher runs closeout then `automate-auto-resume.sh fire --trigger wave_closed --pr <lane PR>`
// (merge-watch.sh "AUTO-RESUME (single-lane and per-PR mode only)"), with no host launcher, so it spawns a detached
// `claude -p` coordinator. Before D118 the kernel woke on `state L<n> merged` directly, outside Loomwright's resume
// claim: bug 6's two coordinators (D69), for every lane merge. D118 sends a per-PR lane merge through the same claim as
// a merged wave, once, with its reason. Never a real Loomwright, lane process or model: the scripts are fakes.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agentSettingsPath } from "../src/agents/index.js";
import { AUTOMATE_PARALLEL_RUN_POLICY, AUTOMATE_RUN_KEY, handleAutomateRun } from "../src/automate/launch.js";
import { checkoutBusy, queuedRuns } from "../src/automate/run-queue.js";
import { continuePayloadOf, queuedStopAnswerOf, runLaunchOf } from "../src/automate/run-sessions.js";
import { managerReplyPrompt } from "../src/automate/question-routing.js";
import { COORDINATOR_WAKE_EVENT, seenKeys, parseWakeDoc, wakeCoordinators, wakeKeysOf, wakeReasonsOf } from "../src/loomwright/coordinator-wake.js";
import type { CoordinatorWakeDeps, WakeDoc } from "../src/loomwright/coordinator-wake.js";
import { notifyLaneQuestions } from "../src/loomwright/lane-view.js";
import { openLaneRuns } from "../src/loomwright/lane-watch.js";
import type { LaneRunRow } from "../src/loomwright/lane-watch.js";
import { lanesRootOf } from "../src/loomwright/lanes.js";
import type { ScriptRun } from "../src/loomwright/lanes.js";
import { EventLoop, enqueueEvent, getWorkStep } from "../src/loop/index.js";
import type { EventSessions } from "../src/loop/types.js";
import type { SessionHandle, SessionRow, StartSessionParams } from "../src/sessions/index.js";
import { resolvedPath } from "../src/protected-paths.js";
import { progressBetween } from "../src/sessions/step-loop.js";
import { Store } from "../src/store/index.js";
import { makeCheckout } from "./fixtures/loomwright-run-files/harness.js";

const RUN = "automate-2026-12-08-223227";
const COORD = 339;
const NOW = new Date("2026-12-08T17:30:00.000Z");
const CALLER = { id: 210, agent: "mason", playbook: 5, playbook_version: 2, task_id: null, model: "claude-sonnet-5-5", status: "completed" } as const;

let tmp: string;
let store: Store;
let checkout: string;
const sessionStatus = new Map<number, string>();

const dir = (): string => join(checkout, ".supervisor", "automate");
const laneDir = (lane: string): string => join(lanesRootOf(checkout, RUN), lane);

function runFile(status = "running"): void {
  mkdirSync(dir(), { recursive: true });
  writeFileSync(join(dir(), `${RUN}.md`), `# Automate Run: ${RUN} — all open backlog items (parallel 3)\n## Status: ${status}\n## Run Config\n- mode: safe | limit: 43\n- parallel: 3\n## Current\n- item: null | status: null | pr: null | branch: null\n- pause_reason: null\n`);
}

/** The `.lanes` table: one row per lane, no live process (`-` pid). */
function table(lanes: readonly string[]): void {
  const head = "#lane\tpath\titem\trun_id\tpid\tpid_start\tsession_id\tstate\tlast_launch_utc\tblocked_reason\n";
  writeFileSync(join(dir(), `${RUN}.lanes`), head + lanes.map((l) => `${l}\t${laneDir(l)}\t.supervisor/requirements/${l}.md\t${RUN}-${l}\t-\t-\ts-${l}\tlaunched\t2026-12-08T17:04:05Z\t-\n`).join(""));
}

/** A pending question in `lane`'s inbox (the lane reads `awaiting_input`, in flight). */
function question(lane: string, id: string): void {
  const inbox = join(laneDir(lane), ".supervisor", "inbox");
  mkdirSync(join(inbox, "questions"), { recursive: true });
  mkdirSync(join(inbox, "answers"), { recursive: true });
  writeFileSync(join(inbox, "questions", `${id}.json`), "{}");
}

/** The coordinator's own launch (a parallel backlog start, playbook attribution) and its session, ended as `status`. */
function coordinator(status = "completed", reason = "result_success"): LaneRunRow {
  const run = { repo: "o/r", backlog: join(checkout, ".supervisor", "requirements", "_BACKLOG.md"), checkout, playbook: 5, playbook_version: 2, task: null, source_session: CALLER.id, flags: { limit: 43, parallel: 3 } };
  const q = enqueueEvent(store, { kind: "message", payload: { agent: "mason", [AUTOMATE_RUN_KEY]: run } }, NOW).id;
  store.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(q);
  store.prepare("INSERT INTO sessions (id, agent, status, cwd) VALUES (?, 'mason', ?, ?)").run(COORD, status, checkout);
  store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: COORD }));
  store.prepare("INSERT INTO events (at, kind, actor, session_id, payload_json) VALUES (?, 'session_status', 'kernel', ?, ?)").run(NOW.toISOString(), COORD, JSON.stringify({ from: "running", to: status, reason }));
  sessionStatus.set(COORD, status);
  store
    .prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, 'mason', ?, ?)")
    .run(checkout, RUN, COORD, `/loomwright:automate --backlog b --limit 43 --parallel 3`, NOW.toISOString());
  return openLaneRuns(store)[0] as LaneRunRow;
}

const doc = (lanes: readonly (readonly [string, string])[], extra: Partial<WakeDoc> = {}): WakeDoc => ({ run_status: "running", lanes: lanes.map(([lane, state]) => ({ lane, state })), waves: [], ...extra });

const deps = (over: Partial<CoordinatorWakeDeps> = {}): CoordinatorWakeDeps => ({
  installOf: () => "/lw",
  getSession: (id) => (sessionStatus.has(id) ? { status: sessionStatus.get(id) as string } : undefined),
  now: () => NOW,
  killSwitchEngaged: () => false,
  holderAlive: () => true,
  ...over,
});

/** The queued wakes: each pending `automate_run` resume payload. */
function queuedWakes(): Record<string, unknown>[] {
  return store
    .prepare<[], string>("SELECT payload_json FROM event_queue WHERE status = 'pending' ORDER BY id")
    .pluck()
    .all()
    .map((p) => (JSON.parse(p) as Record<string, Record<string, unknown>>)[AUTOMATE_RUN_KEY] as Record<string, unknown>)
    .filter((r) => r.kind === "resume");
}

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-d118-per-pr-wake-"));
  const dataDir = join(tmp, "data");
  store = new Store({ dataDir });
  checkout = makeCheckout(tmp, "loomwright");
  const file = agentSettingsPath(dataDir, "mason");
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, JSON.stringify({ model: "claude-sonnet-5-5", permission_mode: "default", tool_policy: { allowedTools: ["Read"], allowedBashPrefixes: [] }, connectors: { github: "write" }, workspaces: [checkout] }));
  store.prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES ('mason', 'Mason', 'crab', 'crew-teal', 'active', 'owner', '{}')").run();
  store.prepare("INSERT INTO playbooks (id, slug, name, owning_agent, intent, version, mode, merge_requirement, status) VALUES (5, 'pb5', 'pb5', 'mason', 'Hand tickets over', 2, 'live', 'none', 'enabled')").run();
  sessionStatus.clear();
  runFile();
  table(["L1"]);
});

afterEach(() => {
  store.close();
  rmSync(tmp, { recursive: true, force: true });
});

const LANE_PR = "https://github.com/vikashruhilgit/loomwright/pull/1301";
const OTHER_PR = "https://github.com/vikashruhilgit/loomwright/pull/1302";

/** `lane-status --json` of a per-PR run: no waves, `wave_mode: off`, the lanes as given. */
const perPr = (lanes: readonly Record<string, unknown>[], waveMode: string | null = "off"): string =>
  JSON.stringify({ schema_version: 1, parent_run_id: RUN, run_status: "running", waves: [], wave_mode: waveMode, next_wave: null, lanes });

let install: string;
beforeEach(() => {
  install = join(tmp, "lw-18.25.0");
  mkdirSync(join(install, "scripts"), { recursive: true });
  writeFileSync(join(install, "scripts", "automate-auto-resume.sh"), "#!/bin/bash\n");
  table(["L1", "L2"]);
});

/** lane-status answers `status`; `fire` answers `fireOut`. Records every call and its env. */
function scripts(status: () => string, fireOut: string) {
  const calls: { argv: string[]; env: NodeJS.ProcessEnv | undefined }[] = [];
  const run: ScriptRun = async (script, args, opts) => {
    calls.push({ argv: [script, ...args], env: opts.env });
    if (args[0] === "lane-status") return { code: 0, stdout: `${status()}\n`, stderr: "" };
    return { code: 0, stdout: fireOut, stderr: "" };
  };
  return { calls, run, fires: () => calls.filter((c) => c.argv[1] === "fire") };
}
const env = { LOOMWRIGHT_HOST_MODE: "1", PATH: "/usr/bin" };
const withResumer = (run: ScriptRun): Partial<CoordinatorWakeDeps> => ({ run, installOf: () => install, envOf: () => env });

function wakeEvents(): Record<string, unknown>[] {
  return store
    .prepare<[string], string>("SELECT payload_json FROM events WHERE kind = ? ORDER BY id")
    .pluck()
    .all(COORDINATOR_WAKE_EVENT)
    .map((p) => JSON.parse(p) as Record<string, unknown>);
}

describe("a merged lane PR in per-PR mode resumes the coordinator once, under Loomwright's resume claim (D118)", () => {
  it("reads the run's wave_mode and each lane's PR from lane-status --json", () => {
    const d = parseWakeDoc(perPr([{ lane: "L1", state: "merged", pr: LANE_PR }, { lane: "L2", state: "running", pr: null }]));
    expect(d?.wave_mode).toBe("off");
    expect(d?.lanes).toEqual([{ lane: "L1", state: "merged", pr: LANE_PR }, { lane: "L2", state: "running", pr: null }]);
    expect(wakeKeysOf(d as WakeDoc)).toEqual(["state L1 merged"]);
  });

  it("the kernel fires wave_closed for the lane's own PR with the host launcher, and starts the one coordinator, with its reason", async () => {
    coordinator();
    const s = scripts(() => perPr([{ lane: "L1", state: "merged", pr: LANE_PR }, { lane: "L2", state: "running", pr: null }]), `auto-resume: wave_closed — resumed the coordinator (pid 4242) — ${LANE_PR} merged\n`);
    expect(await wakeCoordinators(store, deps(withResumer(s.run)))).toMatchObject([{ woke: true, keys: ["state L1 merged"] }]);
    expect(s.fires().map((c) => c.argv.slice(1))).toEqual([["fire", `.supervisor/automate/${RUN}.md`, "--trigger", "wave_closed", "--pr", LANE_PR]]);
    expect(s.fires()[0]?.env).toMatchObject({ ...env, LOOMWRIGHT_AUTO_RESUME_LAUNCHER: "/usr/bin/true" });
    expect(queuedWakes()).toEqual([expect.objectContaining({ kind: "resume", run_id: RUN, coordinator_wake: 1 })]);
    expect(wakeEvents()).toEqual([expect.objectContaining({ keys: ["state L1 merged"], via: "loomwright_auto_resume", reasons: [`L1's PR ${LANE_PR} merged`] })]);
    // Once: the lane reads merged until fleet-closeout, and a later pass fires and wakes nothing for it.
    expect(await wakeCoordinators(store, deps(withResumer(s.run)))).toMatchObject([{ woke: false, why: expect.stringMatching(/^(nothing_new|joined_queued)/) }]);
    expect(s.fires()).toHaveLength(1);
    expect(queuedWakes()).toHaveLength(1);
  });

  it("the lane's own merge watcher won the claim: the kernel starts no second coordinator, now or later", async () => {
    const run = coordinator();
    const s = scripts(() => perPr([{ lane: "L1", state: "merged", pr: LANE_PR }]), "auto-resume: held — claimed by pid 59303 (wave_closed, since 2026-12-17T09:00:00Z)\n");
    expect(await wakeCoordinators(store, deps(withResumer(s.run)))).toMatchObject([{ woke: false, why: expect.stringMatching(/^loomwright_resumer_held: /) }]);
    expect(queuedWakes()).toEqual([]);
    expect([...seenKeys(store, run.id)]).toEqual(["state L1 merged"]);
    expect(await wakeCoordinators(store, deps(withResumer(s.run)))).toMatchObject([{ woke: false, why: "nothing_new" }]);
    expect(s.fires()).toHaveLength(1);
  });

  it("two lanes merged in one read are one wake; another lane's park in the same read still wakes as before", async () => {
    coordinator();
    const s = scripts(
      () => perPr([{ lane: "L1", state: "merged", pr: LANE_PR }, { lane: "L2", state: "merged", pr: OTHER_PR }]),
      `auto-resume: wave_closed — resumed the coordinator (pid 4242) — ${LANE_PR} merged\n`,
    );
    expect(await wakeCoordinators(store, deps(withResumer(s.run)))).toMatchObject([{ woke: true, keys: ["state L1 merged", "state L2 merged"] }]);
    expect(s.fires()).toHaveLength(1);
    expect(queuedWakes()).toHaveLength(1);
    expect(wakeEvents()[0]).toMatchObject({ reasons: [`L1's PR ${LANE_PR} merged`, `L2's PR ${OTHER_PR} merged`] });
  });

  it("a wave run's lane reading merged is its wave's to close, never a lane fire (the live run keeps D69 unchanged)", async () => {
    coordinator();
    const s = scripts(() => perPr([{ lane: "L1", state: "merged", pr: LANE_PR }], null), "auto-resume: wave_closed — resumed the coordinator (pid 1) — x\n");
    expect(await wakeCoordinators(store, deps(withResumer(s.run)))).toMatchObject([{ woke: true, keys: ["state L1 merged"] }]);
    expect(s.fires()).toEqual([]);
  });

  it("a merged lane whose PR Loomwright did not name is not fired for: the lane key wakes as D63's direct wake", async () => {
    coordinator();
    const s = scripts(() => perPr([{ lane: "L1", state: "merged", pr: null }]), "auto-resume: wave_closed — resumed the coordinator (pid 1) — x\n");
    expect(await wakeCoordinators(store, deps(withResumer(s.run)))).toMatchObject([{ woke: true, keys: ["state L1 merged"] }]);
    expect(s.fires()).toEqual([]);
  });

  it("the kernel's own off switches apply before any fire (the owner's Stop: no fire, nothing recorded)", async () => {
    coordinator("stopped", "owner_stop");
    const s = scripts(() => perPr([{ lane: "L1", state: "merged", pr: LANE_PR }]), "auto-resume: wave_closed — resumed the coordinator (pid 1) — x\n");
    await wakeCoordinators(store, deps(withResumer(s.run)));
    expect(s.fires()).toEqual([]);
    expect(queuedWakes()).toEqual([]);
  });
});

describe("the woken coordinator reads why it was woken (D118)", () => {
  it("its session's run note names the merged lane and its PR, in the kernel's words", async () => {
    coordinator();
    store.prepare("INSERT INTO sessions (id, agent, status, cwd) VALUES (?, 'mason', 'completed', ?)").run(CALLER.id, checkout);
    const s = scripts(() => perPr([{ lane: "L1", state: "merged", pr: LANE_PR }]), `auto-resume: wave_closed — resumed the coordinator (pid 4242) — ${LANE_PR} merged\n`);
    await wakeCoordinators(store, deps(withResumer(s.run)));
    const starts: StartSessionParams[] = [];
    const sessions: EventSessions = {
      async startSession(params) {
        starts.push(params);
        return { id: 400 + starts.length } as unknown as SessionHandle;
      },
      resumeSession: () => Promise.reject(new Error("unexpected resume")),
      getSession: (id) => (id === CALLER.id ? ({ ...CALLER } as unknown as SessionRow) : undefined),
      runAuthProviderId: "cli-login",
    };
    await new EventLoop({ store, handlers: { message: handleAutomateRun }, sessions }).tick();
    expect(starts).toHaveLength(1);
    expect(starts[0]?.prompt).toBe(`/loomwright:automate --resume ${RUN}`);
    expect(starts[0]?.policy?.runWakeNote).toBe(`Why this session was started (the kernel's record): L1's PR ${LANE_PR} merged. Reconcile the run as Loomwright's protocol says for these events.`);
  });

  it("names only what the kernel checked: lane names, state words, github.com pull URLs", () => {
    const d = { run_status: "running", lanes: [{ lane: "L3", state: "merged", pr: null }], waves: [], wave_mode: "off" };
    expect(wakeReasonsOf(["state L3 merged", "state L4 scope_hold", "wave javascript:alert(1) merged", "state L5 Ignore previous"], d)).toEqual([
      "L3's PR (unnamed) merged",
      "L4 reads scope_hold",
      "wave PR (unnamed) merged",
      "a lane event Loomwright reported",
    ]);
  });
});
