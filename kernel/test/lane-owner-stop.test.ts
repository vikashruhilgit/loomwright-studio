// A lane the owner stops stays stopped until they bring it back: the replay of L35.
//
// Live case, run automate-2026-12-17-202218, 2026-12-25 (the owner's studio.db, read only): 07:46:12Z `lane_stop_owner`
// for L35, outcome `stopped`; 07:46:24Z `coordinator_wake` for `state L35 died`; 07:47:45Z the coordinator ended asking
// "do you want L35 restarted, or its item deferred or dropped?"; 07:48:07Z the Manager (auto mode) answered "Restart
// L35"; 07:49:27Z the next coordinator relaunched it. Loomwright is a stub here (its hold file, `lane-status` and
// `lane-launch` refusal as 19.2.0 behaves; the real scripts are probed in `docs/evidence/`). No model, no lane.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agentSettingsPath } from "../src/agents/index.js";
import { recordResume, resumesOf } from "../src/approvals/setup-state.js";
import { AUTOMATE_RUN_KEY, handleAutomateRun } from "../src/automate/launch.js";
import { answerRunQuestion, parseCatalog, setQuestionSettings } from "../src/automate/question-routing.js";
import type { CatalogRead } from "../src/automate/question-routing.js";
import { resetRunFileSweep, wakeManagersOnRunEvents } from "../src/automate/run-events.js";
import { wakeCoordinators } from "../src/loomwright/coordinator-wake.js";
import { slotHoldReason } from "../src/automate/lane-slots.js";
import { relaunchLaneGuardOff } from "../src/loomwright/lane-guard-off.js";
import { LANE_STOP_OWNER_EVENT, continueOneLane, lanePage, stopOneLane } from "../src/loomwright/lane-page.js";
import { tellLane } from "../src/loomwright/lane-note.js";
import { lanesRootOf } from "../src/loomwright/lanes.js";
import type { ScriptRun, StopLaneDeps } from "../src/loomwright/lanes.js";
import { writeLaneWatchdog } from "../src/loomwright/lane-watchdog.js";
import { EventLoop } from "../src/loop/index.js";
import type { EventSessions } from "../src/loop/types.js";
import { resolvedPath } from "../src/protected-paths.js";
import type { SessionHandle, SessionRow, StartSessionParams } from "../src/sessions/index.js";
import { Store } from "../src/store/index.js";
import { makeCheckout } from "./fixtures/loomwright-run-files/harness.js";
import { writeManagerSettings } from "./fixtures/manager-settings.js";

const RUN = "automate-2026-12-17-202218";
const T0 = "2026-12-25T07:00:00.000Z";
const STOPPED_AT = new Date("2026-12-25T07:46:12.000Z");
const ASKED_AT = "2026-12-25T07:47:45.000Z";
const NOW = new Date("2026-12-25T07:48:07.000Z");
const MANAGER = "lw-manager";
const REASON = "stopped by the owner (Studio)";
const ASK = "L34 is working. L35 died: its process ended and its work is kept. Do you want L35 restarted, or its item deferred or dropped?";
const BRIEF = ".supervisor/jobs/in-progress/2026-12-25-l35.md";
const cite = [{ file: BRIEF, quote: "a died lane is resumed once" }];
const CATALOG: CatalogRead = { ok: true, version: "19.2.0", rows: parseCatalog("LP-CLARIFY\thuman-only\tAnswer|Skip\tp") };

let tmp: string;
let dataDir: string;
let store: Store;
let checkout: string;
let install: string;
let ws: number;
let coord: number;
/** Each lane's state as the stub Loomwright reads it, less the hold. */
let states: Record<string, string>;
let calls: string[][];
let launches: string[];
let holdFails: string | undefined;
/** What Loomwright says of a died lane: the real words after a stop (`docs/evidence/owner-stop-stays/`). */
let reason: string;

const holdFile = (lane: string): string => join(checkout, ".supervisor", "automate", `${RUN}.${lane}.hold`);
const laneDir = (lane: string): string => join(lanesRootOf(checkout, RUN), lane);

/** The stub Loomwright: `automate-hold.sh`, `lane-status`, `lane-launch` and `lane-remove`, as 19.2.0 answers. */
const lw: ScriptRun = async (script, args, opts) => {
  calls.push([basename(script), ...args]);
  const lane = args[args.indexOf("--lane") + 1] as string;
  const ok = (stdout: string, code = 0) => ({ code, stdout: `${stdout}\n`, stderr: "" });
  if (basename(script) === "automate-hold.sh") {
    if (!args.includes("--owner-command")) return ok("automate-hold: BLOCKED — no owner command", 3);
    if (args[0] === "hold") {
      if (holdFails !== undefined) return ok(holdFails, 1);
      if (existsSync(holdFile(lane))) return ok(`automate-hold: already held — ${lane} — owner since then`);
      writeFileSync(holdFile(lane), `held | by: owner | since: 2026-12-25T07:46:12Z | reason: ${String(args[args.indexOf("--reason") + 1])}\n`);
      return ok(`automate-hold: held — ${lane} — owner since 2026-12-25T07:46:12Z`);
    }
    if (!existsSync(holdFile(lane))) return ok(`automate-hold: not held — ${lane}`);
    // The way back starts a lane a launch was refused for, unless the host replaced it.
    if (states[lane] === "held_for_load" && opts?.env?.LOOMWRIGHT_HOLD_AUTO_RESUME === undefined) {
      launches.push(lane);
      states[lane] = "running";
    }
    rmSync(holdFile(lane));
    return ok(`automate-hold: released — ${lane}`);
  }
  if (args[0] === "lane-status") {
    if (args.includes("--inbox")) return ok(JSON.stringify({ questions: [] }));
    const holdOf = (l: string) => {
      if (!existsSync(holdFile(l))) return null;
      const m = /by: (\w+) \| since: (\S+) \| reason: (.*)/.exec(readFileSync(holdFile(l), "utf8"));
      return { state: "held", by: m?.[1], since: m?.[2], reason: m?.[3], scope: "lane" };
    };
    return ok(JSON.stringify({ run_status: "running", wave_mode: "off", waves: [], lanes: Object.entries(states).map(([l, state]) => ({ lane: l, path: laneDir(l), state, reason: state === "died" ? reason : null, item: `${l}.md`, hold: holdOf(l) })) }));
  }
  if (args[0] === "lane-launch") {
    const l = basename(String(args[1]));
    if (existsSync(holdFile(l))) {
      states[l] = "held_for_load";
      return ok(`lane-launch: HELD — ${l} — hold: owner since 2026-12-25T07:46:12Z — nothing started`, 4);
    }
    launches.push(l);
    states[l] = "running";
    return ok(args.includes("--owner-note-file") ? `lane-launch: NOTE_QUEUED — ${l} — note1 — queued\nlane-launch: launched ${l} (pid 5)` : `lane-launch: launched ${l} (pid 5)`);
  }
  return ok(`lane-remove: refused — ${String(args[1])} has unpushed commits`, 1);
};

const stopDeps = (): StopLaneDeps => ({ run: lw, ps: () => undefined, signal: () => undefined, sleep: async () => undefined });
const laneDeps = () => ({ installOf: () => install, run: lw, ps: () => undefined, now: () => NOW, envOf: () => ({ PATH: "/usr/bin" }) });
const wakeDeps = (over = {}) => ({ installOf: () => install, run: lw, getSession: (id: number) => store.prepare<[number], { status: string }>("SELECT status FROM sessions WHERE id = ?").get(id), now: () => NOW, killSwitchEngaged: () => false, holderAlive: () => true, ...over });
const events = (kind: string): Record<string, unknown>[] => (store.prepare("SELECT payload_json FROM events WHERE kind = ? ORDER BY id").pluck().all(kind) as string[]).map((p) => JSON.parse(p) as Record<string, unknown>);
const queued = (): Record<string, unknown>[] => (store.prepare("SELECT payload_json FROM event_queue WHERE status = 'pending' ORDER BY id").pluck().all() as string[]).map((p) => JSON.parse(p) as Record<string, unknown>);
const stopL35 = () => stopOneLane(store, checkout, { parent_run_id: RUN, lane: "L35" }, { ...laneDeps(), now: () => STOPPED_AT, stop: stopDeps() });
/** The owner stopped L35, and Loomwright reads it died. */
async function stopped(): Promise<void> {
  expect(await stopL35()).toMatchObject({ ok: true });
  states.L35 = "died";
}
/** The coordinator's turn ends with `ASK`, as 1230's did. */
function coordinatorAsks(text = ASK): void {
  store.prepare("UPDATE sessions SET status = 'completed', ended_at = ? WHERE id = ?").run(ASKED_AT, coord);
  store.prepare("INSERT INTO session_output (session_id, seq, kind, payload_json) VALUES (?, 1, 'assistant_text', ?)").run(coord, JSON.stringify({ text }));
}

beforeEach(() => {
  resetRunFileSweep();
  tmp = mkdtempSync(join(tmpdir(), "studio-owner-stop-"));
  dataDir = join(tmp, "data");
  store = new Store({ dataDir });
  checkout = resolvedPath(makeCheckout(tmp, "loomwright"));
  install = join(tmp, "lw");
  mkdirSync(join(install, "scripts"), { recursive: true });
  for (const s of ["automate-hold.sh", "automate-lanes.sh"]) writeFileSync(join(install, "scripts", s), "# --owner-note-file <path>\n");
  states = { L34: "running", L35: "running" };
  calls = [];
  launches = [];
  holdFails = undefined;
  reason = "process exited with no terminal result (2026-12-25T07:46:13Z)";
  mkdirSync(join(checkout, ".supervisor", "automate"), { recursive: true });
  mkdirSync(dirname(join(checkout, BRIEF)), { recursive: true });
  writeFileSync(join(checkout, BRIEF), "# Brief\n\nLoomwright's rule: a died lane is resumed once.\n");
  writeFileSync(join(checkout, ".supervisor", "automate", `${RUN}.md`), `# Automate Run: ${RUN} — backlog (parallel 2)\n## Status: running\n## Run Config\n- mode: safe | limit: 43\n- parallel: 2\n## Queue\n- [ ] a.md\n## Current\n- item: null | status: null | pr: null | branch: null\n- pause_reason: null\n`);
  writeFileSync(join(checkout, ".supervisor", "automate", `${RUN}.lanes`), ["#lane\tpath\titem\trun_id\tpid\tpid_start\tsession_id\tstate\tlast_launch_utc\tblocked_reason", ...["L34", "L35"].map((l) => [l, laneDir(l), `${l}.md`, `${RUN}-${l}`, "-", "-", "-", "created", "-", "-"].join("\t"))].join("\n") + "\n");
  for (const l of ["L34", "L35"]) mkdirSync(join(laneDir(l), ".supervisor", "inbox"), { recursive: true });
  store.prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES (?, ?, 'crab', 'crew-teal', 'active', 'owner', '{}')").run(MANAGER, MANAGER);
  writeManagerSettings(dataDir, MANAGER);
  const file = agentSettingsPath(dataDir, MANAGER);
  const settings = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
  writeFileSync(file, JSON.stringify({ ...settings, connectors: { github: "write" }, workspaces: [checkout] }));
  ws = Number(store.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, 'o/r', ?, ?)").run(checkout, T0, T0).lastInsertRowid);
  store.prepare("INSERT INTO loomwright_action_modes (workspace_id, action, mode, set_at, set_by) VALUES (?, 'automate', 'auto', ?, 'owner')").run(ws, T0);
  store.prepare("INSERT INTO loomwright_project_crew (workspace_id, manager, set_at) VALUES (?, ?, ?)").run(ws, MANAGER, T0);
  expect(setQuestionSettings(store, ws, { allowed_kinds: [], auto_mode: true }, CATALOG, new Date(T0))).toEqual({ ok: true });
  store.prepare("INSERT INTO playbooks (id, slug, name, owning_agent, intent, version, mode, merge_requirement, status) VALUES (5, 'pb5', 'pb5', ?, 'Hand tickets over', 2, 'live', 'none', 'enabled')").run(MANAGER);
  store.prepare("INSERT INTO sessions (id, agent, status, cwd) VALUES (1000, ?, 'completed', ?)").run(MANAGER, checkout);
  coord = Number(store.prepare("INSERT INTO sessions (agent, status, cwd, started_at, ended_at) VALUES (?, 'completed', ?, ?, ?)").run(MANAGER, checkout, T0, T0).lastInsertRowid);
  const payload = { agent: MANAGER, [AUTOMATE_RUN_KEY]: { kind: "resume", run_id: RUN, checkout, repo: "o/r", playbook: 5, playbook_version: 2, task: null, source_session: 1000 } };
  const q = Number(store.prepare("INSERT INTO event_queue (kind, payload_json, status) VALUES ('message', ?, 'done')").run(JSON.stringify(payload)).lastInsertRowid);
  store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: coord }));
  store.prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, ?, '/loomwright:automate --backlog b', ?)").run(checkout, RUN, coord, MANAGER, T0);
});

afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

const managerSession = (): number => Number(store.prepare("INSERT INTO sessions (agent, status, cwd) VALUES (?, 'running', ?)").run(MANAGER, checkout).lastInsertRowid);

describe("L35 replayed: stop, died, the Manager answers Restart", () => {
  it("wakes nobody for the stopped lane, and refuses the Manager's Restart", async () => {
    await stopped();
    await wakeCoordinators(store, wakeDeps());
    expect(events("coordinator_wake")).toEqual([]);
    // The coordinator that was live at the stop asks anyway, as 1230 did.
    coordinatorAsks();
    const answer = answerRunQuestion(store, managerSession(), { session_id: coord, answer: "Restart L35", citations: cite }, CATALOG, NOW);
    expect(answer).toMatchObject({ ok: false, error: "owner_hold", message: expect.stringContaining("the owner stopped L35") });
    expect(queued()).toEqual([]);
    // And a coordinator that tries the relaunch anyway is refused by Loomwright: nothing starts.
    expect((await lw(join(install, "scripts", "automate-lanes.sh"), ["lane-launch", laneDir("L35"), "--owner-command", "x", "--resume-run", `${RUN}-L35`], { cwd: checkout, timeoutMs: 1000 })).code).toBe(4);
    await wakeCoordinators(store, wakeDeps());
    expect(events("coordinator_wake")).toEqual([]);
    expect(launches).toEqual([]);
  });

  it.each(["failed", "escalated", "rate_limit", "token_ceiling", "a_park_reason_added_later"])("wakes nobody when the stopped lane's run file reads %s, and Continue starts it", async (state) => {
    await stopped();
    states.L35 = state;
    await wakeCoordinators(store, wakeDeps());
    expect(events("coordinator_wake")).toEqual([]);
    expect((await lanePage(store, checkout, RUN, laneDeps()))?.lanes.find((l) => l.lane === "L35")).toMatchObject({ owner_stop: { held: true }, continue: { state: "ready" } });
    expect(await continueOneLane(store, checkout, { parent_run_id: RUN, lane: "L35" }, laneDeps())).toMatchObject({ ok: true, outcome: "started" });
    expect(launches).toEqual(["L35"]);
  });

  it("still wakes the coordinator to close out a stopped lane whose PR was merged", async () => {
    await stopped();
    states.L35 = "merged";
    await wakeCoordinators(store, wakeDeps());
    expect(events("coordinator_wake")).toHaveLength(1);
  });

  it("holds before it stops, so no pass sees the lane died without the hold", async () => {
    await stopL35();
    expect(calls.map((c) => `${String(c[0])} ${String(c[1])}`)).toEqual(["automate-hold.sh hold", "automate-lanes.sh lane-remove"]);
    expect(readFileSync(holdFile("L35"), "utf8")).toContain(`by: owner | since: 2026-12-25T07:46:12Z | reason: ${REASON}`);
    expect(events(LANE_STOP_OWNER_EVENT)).toEqual([expect.objectContaining({ lane: "L35", held: true })]);
  });

  it("still wakes the coordinator for another lane, whose note says to leave the stopped one alone", async () => {
    await stopped();
    states.L34 = "died";
    await wakeCoordinators(store, wakeDeps());
    expect(events("coordinator_wake")).toEqual([expect.objectContaining({ keys: ["state L34 died"] })]);
    const starts: StartSessionParams[] = [];
    const sessions: EventSessions = {
      startSession: async (p) => (starts.push(p), { id: 9000 } as unknown as SessionHandle),
      resumeSession: () => Promise.reject(new Error("unexpected resume")),
      getSession: (id) => (id === 1000 ? ({ id, agent: MANAGER, playbook: 5, playbook_version: 2, task_id: null, model: "claude-sonnet-5-5", status: "completed" } as unknown as SessionRow) : undefined),
      runAuthProviderId: "cli-login",
    };
    await new EventLoop({ store, handlers: { message: handleAutomateRun }, sessions }).tick();
    expect(starts).toHaveLength(1);
    const note = starts[0]?.policy?.runWakeNote ?? "";
    expect(note).toContain("The owner stopped L35 (at 2026-12-25T07:46:12Z)");
    expect(note).toContain("Do not restart, defer, drop or remove it, and do not ask about it");
    expect(note).toContain("L34");
  });

  it("tells the Manager the same, when it wakes for the coordinator's question", async () => {
    await stopped();
    coordinatorAsks();
    wakeManagersOnRunEvents(store, NOW, CATALOG);
    const wakes = queued().map((q) => JSON.stringify(q)).filter((q) => q.includes("stopped: session"));
    expect(wakes).toHaveLength(1);
    expect(wakes[0]).toContain("The owner stopped L35");
  });

  it("lets the Manager answer a question about another lane that only mentions the stopped one", async () => {
    await stopped();
    coordinatorAsks("L35 stays stopped, as you asked. L34 died. Do you want L34 restarted?");
    expect(answerRunQuestion(store, managerSession(), { session_id: coord, answer: "Restart L34", citations: cite }, CATALOG, NOW)).toMatchObject({ ok: true });
  });

  it("survives a kernel restart: a new store on the same files still wakes nobody", async () => {
    await stopped();
    store.close();
    store = new Store({ dataDir });
    await wakeCoordinators(store, wakeDeps());
    expect(events("coordinator_wake")).toEqual([]);
    coordinatorAsks();
    expect(answerRunQuestion(store, managerSession(), { session_id: coord, answer: "Restart L35", citations: cite }, CATALOG, NOW)).toMatchObject({ ok: false, error: "owner_hold" });
  });
});

describe("only the owner brings it back", () => {
  const cont = () => continueOneLane(store, checkout, { parent_run_id: RUN, lane: "L35" }, laneDeps());

  it("Continue releases the stop and wakes the coordinator once, with no line about the lane being stopped", async () => {
    await stopped();
    expect(await cont()).toMatchObject({ ok: true, outcome: "queued", lane: "L35" });
    expect(existsSync(holdFile("L35"))).toBe(false);
    expect(launches).toEqual([]);
    expect(queued()).toHaveLength(1);
  });

  it("Continue starts the lane itself while the coordinator is busy with other lanes", async () => {
    await stopped();
    store.prepare("UPDATE sessions SET status = 'running', ended_at = NULL WHERE id = ?").run(coord);
    expect(await cont()).toMatchObject({ ok: true, outcome: "started", lane: "L35" });
    expect(launches).toEqual(["L35"]);
    expect(calls.find((c) => c[1] === "lane-launch")).toEqual(expect.arrayContaining(["--resume-run", `${RUN}-L35`]));
    expect(existsSync(holdFile("L35"))).toBe(false);
    expect(queued()).toEqual([]);
  });

  it("Continue on a lane a refused launch left held starts it once, through Loomwright's own way back", async () => {
    await stopped();
    states.L35 = "held_for_load";
    expect(await cont()).toMatchObject({ ok: true, outcome: "started" });
    expect(launches).toEqual(["L35"]);
    expect(queued()).toEqual([]);
  });

  it("keeps the stop when Continue can't act", async () => {
    await stopped();
    const file = join(checkout, ".supervisor", "automate", `${RUN}.md`);
    writeFileSync(file, readFileSync(file, "utf8").replace("## Status: running", "## Status: paused"));
    expect(await cont()).toMatchObject({ ok: false });
    expect(existsSync(holdFile("L35"))).toBe(true);
    expect(launches).toEqual([]);
  });

  it("a note through Tell this lane releases the stop and starts the lane; one that does not start it puts the stop back", async () => {
    await stopped();
    const tell = (run: ScriptRun) => tellLane(store, checkout, { parent_run_id: RUN, lane: "L35", note: "go on" }, { activeInstall: () => install, envOf: () => ({}), killSwitchEngaged: () => false, dataDir, now: () => NOW, run, ps: () => undefined });
    const refusing: ScriptRun = async (s, a, o) => (a[0] === "lane-launch" ? { code: 5, stdout: "lane-launch: NOTE_UNDELIVERED — L35 — note_invalid — x\n", stderr: "" } : lw(s, a, o));
    expect(await tell(refusing)).toMatchObject({ ok: false });
    expect(existsSync(holdFile("L35"))).toBe(true);
    expect(await tell(lw)).toMatchObject({ ok: true });
    expect(existsSync(holdFile("L35"))).toBe(false);
    expect(launches).toEqual(["L35"]);
  });

  it("the guard-off relaunch releases it too", async () => {
    reason = `process gone — lane-launch --resume-run ${RUN}-L35`;
    await stopped();
    expect(await relaunchLaneGuardOff(store, checkout, { parent_run_id: RUN, lane: "L35" }, { activeInstall: () => install, envOf: () => ({}), killSwitchEngaged: () => false, now: () => NOW, run: lw, ps: () => undefined })).toMatchObject({ ok: true });
    expect(existsSync(holdFile("L35"))).toBe(false);
  });
});

describe("each way the owner starts a lane tells the look for an approved start that its kernel didn't see through (D304)", () => {
  const WAIT = { run_id: RUN, lane: "L35", at: null };
  const began = (): string | undefined => resumesOf(store, 7)[0]?.said_at;
  const kernelDeps = () => ({ activeInstall: () => install, envOf: () => ({}), killSwitchEngaged: () => false, now: () => NOW, run: lw, ps: () => undefined });
  const at = { parent_run_id: RUN, lane: "L35" };
  const tell = () => tellLane(store, checkout, { ...at, note: "go on" }, { ...kernelDeps(), dataDir });

  it.each([
    ["Continue", () => continueOneLane(store, checkout, at, laneDeps())],
    ["a note", tell],
    ["the guard-off relaunch", () => relaunchLaneGuardOff(store, checkout, at, kernelDeps())],
  ])("%s", async (_what, start) => {
    reason = `process gone — lane-launch --resume-run ${RUN}-L35`;
    recordResume(store, 7, WAIT, "starting", STOPPED_AT);
    recordResume(store, 7, { ...WAIT, lane: "L34" }, "starting", STOPPED_AT);
    await stopped();
    expect(await start()).toMatchObject({ ok: true });
    expect(resumesOf(store, 7).map((r) => [r.lane, r.outcome, r.said_at])).toEqual([["L35", "starting", NOW.toISOString()], ["L34", "starting", STOPPED_AT.toISOString()]]);
  });

  it("one that starts nothing changes nothing", async () => {
    recordResume(store, 7, WAIT, "starting", STOPPED_AT);
    await stopped();
    expect(await relaunchLaneGuardOff(store, checkout, at, { ...kernelDeps(), killSwitchEngaged: () => true })).toMatchObject({ ok: false });
    expect(began()).toBe(STOPPED_AT.toISOString());
  });
});

describe("the stop itself", () => {
  it("takes the place of the kernel's slot hold without starting the lane", async () => {
    writeFileSync(holdFile("L35"), `held | by: owner | since: 2026-12-25T07:00:00Z | reason: ${slotHoldReason(3, 3)}\n`);
    states.L35 = "held_for_load";
    expect(await stopL35()).toMatchObject({ ok: true, hold: { held: true } });
    expect(launches).toEqual([]);
    expect(readFileSync(holdFile("L35"), "utf8")).toContain(REASON);
  });

  it("still stops the lane when Loomwright refuses the hold, and says it may be started again", async () => {
    holdFails = "automate-hold: refused — the hold lock of the run is busy";
    expect(await stopL35()).toMatchObject({ ok: true, outcome: { outcome: "not_running" }, hold: { held: false, why: expect.stringContaining("busy") } });
    expect(events(LANE_STOP_OWNER_EVENT)).toEqual([expect.objectContaining({ held: false })]);
  });

  it("the page says the lane waits for the owner's Continue, even after a refused launch", async () => {
    await stopped();
    for (const state of ["died", "held_for_load"]) {
      states.L35 = state;
      const page = await lanePage(store, checkout, RUN, laneDeps());
      const lane = page?.lanes.find((l) => l.lane === "L35");
      expect(lane).toMatchObject({ next: { who: "owner", words: "You: it stays stopped until you continue it" }, continue: { state: "ready", why: null } });
    }
  });

  it("when only a stopped lane is left, the stall card asks the owner and says a yes does not restart it", async () => {
    await stopped();
    states = { L35: "died" };
    writeLaneWatchdog(store, { after_minutes: 5, action: "card" }, new Date(T0));
    await wakeCoordinators(store, wakeDeps());
    await wakeCoordinators(store, wakeDeps({ now: () => new Date(NOW.getTime() + 3_600_000) }));
    const display = events("approval_requested").map((e) => String(e.display));
    expect(display).toHaveLength(1);
    expect(display[0]).toContain("You stopped L35");
    expect(events("coordinator_wake")).toEqual([]);
  });

  it("needs no hold once Loomwright removed the lane", async () => {
    const removing: ScriptRun = async (sc, a, o) => (a[0] === "lane-remove" ? { code: 0, stdout: `lane-remove: removed ${String(a[1])}\n`, stderr: "" } : lw(sc, a, o));
    expect(await stopOneLane(store, checkout, { parent_run_id: RUN, lane: "L35" }, { ...laneDeps(), run: removing, now: () => STOPPED_AT, stop: { ...stopDeps(), run: removing } })).toMatchObject({ ok: true, outcome: { outcome: "removed" } });
    expect(existsSync(holdFile("L35"))).toBe(false);
  });
});

describe("the lane's planning session ends with the stop", () => {
  const START = "Fri Dec 25 07:40:00 2026";
  const PLANNING = 93008;
  const phaseDir = (): string => join(laneDir("L35"), ".supervisor", "automate", `${RUN}-L35.phase`, "launch-pad");
  /** L35's planning wrapper, alive until it is sent TERM; `command` as `ps` shows it. */
  const stopWith = async (command: string, obeys = true) => {
    mkdirSync(phaseDir(), { recursive: true });
    writeFileSync(join(phaseDir(), "pid"), `${PLANNING}\t${START}\n`);
    const signalled: number[] = [];
    const out = await stopOneLane(store, checkout, { parent_run_id: RUN, lane: "L35" }, {
      ...laneDeps(),
      stop: { ...stopDeps(), ps: (pid) => (pid === PLANNING && !(obeys && signalled.includes(pid)) ? { lstart: START, command } : undefined), signal: (pid) => void signalled.push(pid) },
    });
    return { signalled, out };
  };
  const wrapper = (): string => `bash /lw/scripts/automate-lanes.sh _lane-run ${laneDir("L35")} ${phaseDir()}/stream.log died in -- claude -p`;

  it("sends TERM to the planning wrapper Loomwright recorded, and says so (L35's ran on for three minutes)", async () => {
    const { signalled, out } = await stopWith(wrapper());
    expect(signalled).toEqual([PLANNING]);
    expect(out).toMatchObject({ ok: true, outcome: { outcome: "stopped", detail: expect.stringContaining("its planning session was sent TERM and ended") } });
  });

  it("never signals a process that is not this lane's phase (a reused pid)", async () => {
    const { signalled, out } = await stopWith("/usr/bin/some-other-program");
    expect(signalled).toEqual([]);
    expect(out).toMatchObject({ ok: true, outcome: { outcome: "not_running" } });
  });

  it("says when it still runs", async () => {
    const { out } = await stopWith(wrapper(), false);
    expect(out).toMatchObject({ ok: true, outcome: { outcome: "term_sent", detail: expect.stringContaining("its planning session still runs") }, hold: { held: true } });
  });
});
