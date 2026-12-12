// D82: every coordinator session the kernel starts is linked to its run at start (`lane_runs.coordinator_session`).
// Live, 2026-12-12 (run automate-2026-12-09-005520, read-only): the owner's Resume started coordinator session 505, the
// Manager (506) answered its question, and the kernel carried the answer back in session 507 (`kind: "continue"`,
// `of: "resume"`). 507's `git -C <L9> merge --no-ff <sha> -m …` was denied `checkout_confinement` (event 112267): the
// lane-integration gate (#448) admits it only for the run's linked coordinator, and only the lane watch's timer linked,
// and never a continuation. Never a real Loomwright, lane process or model: the session manager is a fake.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agentSettingsPath } from "../src/agents/index.js";
import { AUTOMATE_RUN_KEY, handleAutomateRun } from "../src/automate/launch.js";
import { linkCoordinator, linkedCoordinatorOf, linkedRunsOf, runsAtStart } from "../src/loomwright/coordinator-link.js";
import { coordinatorLaneMerge } from "../src/loomwright/lane-integration-gate.js";
import { samplerPinnedPolicy } from "../src/loomwright/lane-sampler-pin.js";
import { parallelOwnerCommand } from "../src/loomwright/lane-watch.js";
import { lanesRootOf } from "../src/loomwright/lanes.js";
import { EventLoop, enqueueEvent, getWorkStep } from "../src/loop/index.js";
import type { EventSessions } from "../src/loop/types.js";
import { decideToolUse, freezePolicy } from "../src/sessions/policy.js";
import type { SessionHandle, SessionRow, StartSessionParams, ToolPolicy } from "../src/sessions/index.js";
import { Store } from "../src/store/index.js";
import { makeCheckout } from "./fixtures/loomwright-run-files/harness.js";

const RUN = "automate-2026-12-09-005520";
const OTHER = "automate-2026-12-08-223227";
const RESUMED = 505;
const RELAY = 507;
const NOW = new Date("2026-12-12T04:49:42.000Z");
const CALLER = { id: 210, agent: "mason", playbook: 5, playbook_version: 2, task_id: null, model: "claude-sonnet-5-5", status: "completed" } as const;
/** Event 112267's message, as session 507 typed it. */
const MSG = '"Merge lane L8 PR #1166 — serialized before L9 (scope re-gate)"';
const LW = "/lw";

let tmp: string;
let store: Store;
let checkout: string;
let sha: string;
let l9: string;

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" }).trim();

const dir = (): string => join(checkout, ".supervisor", "automate");

/** A parallel run file (`parallel: 3`) reading `status`. */
function runFile(run: string, status = "running"): void {
  writeFileSync(join(dir(), `${run}.md`), `# Automate Run: ${run} — all open backlog items (parallel 3)\n## Status: ${status}\n## Run Config\n- mode: safe | limit: 43\n- parallel: 3\n## Current\n- item: null | status: null | pr: null | branch: null\n- pause_reason: null\n`);
}

/** A lane checkout `<co>-lanes/<run>/<lane>` holding one commit, listed in `<run>.lanes` as `scope_hold`. */
function lane(run: string, name: string): string {
  const path = join(lanesRootOf(checkout, run), name);
  mkdirSync(path, { recursive: true });
  git(path, "init", "-q", "-b", "main");
  writeFileSync(join(path, "README.md"), `${name}\n`);
  git(path, "add", "README.md");
  git(path, "commit", "-qm", "base");
  writeFileSync(join(dir(), `${run}.lanes`), `#lane\tpath\titem\trun_id\tpid\tpid_start\tsession_id\tstate\tlast_launch_utc\tblocked_reason\n${name}\t${path}\ta.md\t${run}-${name}\t-\t-\t-\tscope_hold\t-\t-\n`, { flag: "a" });
  return path;
}

/** Session `id`'s recorded launch (`runLaunchOf`): `run`, done. */
function launched(id: number, run: Record<string, unknown>): void {
  const q = enqueueEvent(store, { kind: "message", payload: { agent: "mason", [AUTOMATE_RUN_KEY]: run } }, NOW).id;
  store.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(q);
  store.prepare("INSERT INTO sessions (id, agent, status, cwd, sdk_session_id) VALUES (?, 'mason', 'completed', ?, ?)").run(id, checkout, `sdk-${id}`);
  store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: id }));
}

const attribution = (): Record<string, unknown> => ({ repo: "o/r", checkout, playbook: 5, playbook_version: 2, task: null, source_session: CALLER.id });
const resumeOf = (run: string): Record<string, unknown> => ({ kind: "resume", run_id: run, ...attribution() });

/** The relay: the continued session's launch carried on, `kind: "continue"`, `of` its kind (`continuePayloadOf`). */
function relay(of: Record<string, unknown>, session = RESUMED): number {
  const { kind, ...rest } = of;
  const payload = { ...rest, kind: "continue", of: kind ?? "backlog", session, prompt: "The project's Manager answered your last question." };
  return enqueueEvent(store, { kind: "message", payload: { agent: "mason", [AUTOMATE_RUN_KEY]: payload } }, NOW).id;
}

/** An event loop whose fake session manager starts `next` and records each start. */
function loopWith(starts: StartSessionParams[], next = RELAY): EventLoop {
  const rows = (id: number): SessionRow | undefined => {
    if (id === CALLER.id) return { ...CALLER } as unknown as SessionRow;
    const row = store.prepare<[number], Record<string, unknown>>("SELECT id, agent, status, cwd, sdk_session_id FROM sessions WHERE id = ?").get(id);
    return row === undefined ? undefined : ({ ...row, playbook: 5, playbook_version: 2, model: CALLER.model, task_id: null } as unknown as SessionRow);
  };
  const sessions: EventSessions = {
    async startSession(params) {
      starts.push(params);
      store.prepare("INSERT INTO sessions (id, agent, status, cwd) VALUES (?, 'mason', 'running', ?)").run(next, params.cwd);
      return { id: next } as unknown as SessionHandle;
    },
    resumeSession: () => Promise.reject(new Error("unexpected resume")),
    getSession: rows,
    runAuthProviderId: "cli-login",
  };
  return new EventLoop({ store, handlers: { message: handleAutomateRun }, sessions });
}

const cmd = (laneDir: string): string => `git -C ${laneDir} merge --no-ff ${sha} -m ${MSG}`;
const gate = (session: number, laneDir = l9) => coordinatorLaneMerge(cmd(laneDir), checkout, store, session, () => checkout);
const linkOf = (run = RUN) => store.prepare("SELECT coordinator_session, owner_command, settled_at FROM lane_runs WHERE parent_run_id = ?").get(run);

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "studio-coordinator-link-"));
  const dataDir = join(tmp, "data");
  store = new Store({ dataDir });
  checkout = makeCheckout(tmp, "loomwright");
  mkdirSync(dir(), { recursive: true });
  const file = agentSettingsPath(dataDir, "mason");
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, JSON.stringify({ model: "claude-sonnet-5-5", permission_mode: "default", tool_policy: { allowedTools: ["Read"], allowedBashPrefixes: [] }, connectors: { github: "write" }, workspaces: [checkout] }));
  store.prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES ('mason', 'Mason', 'crab', 'crew-teal', 'active', 'owner', '{}')").run();
  store.prepare("INSERT INTO playbooks (id, slug, name, owning_agent, intent, version, mode, merge_requirement, status) VALUES (5, 'pb5', 'pb5', 'mason', 'Hand tickets over', 2, 'live', 'none', 'enabled')").run();
  store.prepare("INSERT INTO sessions (id, agent, status, cwd) VALUES (?, 'mason', 'completed', ?)").run(CALLER.id, checkout);
  runFile(RUN);
  l9 = lane(RUN, "L9");
  sha = git(l9, "rev-parse", "HEAD");
});

afterEach(() => {
  store.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe("the one coordinator link (linkCoordinator)", () => {
  it("a newer session replaces the link and reopens a settled row; an older or the same one changes nothing", () => {
    const r = { parentRunId: RUN, ownerCommand: `/loomwright:automate --resume ${RUN}` };
    expect(linkCoordinator(store, checkout, r, RESUMED, "mason", NOW)).toBe(true);
    store.prepare("UPDATE lane_runs SET settled_at = 't'").run();
    expect(linkCoordinator(store, checkout, r, RELAY, "mason", NOW)).toBe(true);
    expect(linkOf()).toEqual({ coordinator_session: RELAY, owner_command: r.ownerCommand, settled_at: null });
    expect(linkCoordinator(store, checkout, r, RESUMED, "mason", NOW)).toBe(false);
    expect(linkCoordinator(store, checkout, r, RELAY, "mason", NOW)).toBe(false);
    expect(linkedCoordinatorOf(store, checkout, RUN)).toBe(RELAY);
    expect(linkedRunsOf(store, RESUMED, checkout)).toEqual([]);
    expect(linkedRunsOf(store, RELAY, checkout)).toEqual([r]);
  });

  it("knows at start the resumed run and every run the continued session coordinates", () => {
    linkCoordinator(store, checkout, { parentRunId: OTHER, ownerCommand: "/loomwright:automate --backlog b --parallel 3" }, RESUMED, "mason", NOW);
    expect(runsAtStart(store, checkout, RUN, RESUMED)).toEqual([
      { parentRunId: RUN, ownerCommand: `/loomwright:automate --resume ${RUN}` },
      { parentRunId: OTHER, ownerCommand: "/loomwright:automate --backlog b --parallel 3" },
    ]);
    expect(runsAtStart(store, checkout, undefined, undefined)).toEqual([]);
    // The lane watch's timer reads a continuation as the kind it continues.
    expect(parallelOwnerCommand({ kind: "continue", of: "resume", run_id: RUN }, true)).toBe(`/loomwright:automate --resume ${RUN}`);
    expect(parallelOwnerCommand({ kind: "continue", of: "backlog", backlog: "/w/_BACKLOG.md", flags: { parallel: 3 } }, true)).toBe("/loomwright:automate --backlog /w/_BACKLOG.md --parallel 3");
  });
});

describe("an answer-relay coordinator is linked at its start (event 112267)", () => {
  it("links session 507 in place of 505, admits its L9 merge, and its sampler is pinned to the run at launch", async () => {
    launched(RESUMED, resumeOf(RUN));
    linkCoordinator(store, checkout, { parentRunId: RUN, ownerCommand: `/loomwright:automate --resume ${RUN}` }, RESUMED, "mason", NOW);
    // Before the fix's link, 507 coordinates nothing: event 112267's refusal.
    expect(gate(RELAY)).toBeUndefined();
    const starts: StartSessionParams[] = [];
    const q = relay(resumeOf(RUN));
    await loopWith(starts).tick();
    expect(getWorkStep(store, `event:${q}:automate-run`)?.result).toEqual({ session_id: RELAY });
    expect(starts).toHaveLength(1);
    expect(starts[0]).toMatchObject({ continueFrom: RESUMED, policy: { loomwrightLaneCoordinator: true, loomwrightRunId: RUN } });
    expect(linkOf()).toMatchObject({ coordinator_session: RELAY, owner_command: `/loomwright:automate --resume ${RUN}`, settled_at: null });
    expect(gate(RELAY)).toEqual({ kind: "ok", gitCwd: expect.stringMatching(/\/L9$/) });
    // The superseded coordinator's own resume launch no longer admits it.
    expect(gate(RESUMED)).toBeUndefined();
    // The sampler gate reads the policy's pin, set at launch from the run id (never `lane_runs`): admitted for this run only.
    const policy: ToolPolicy = { ...freezePolicy((starts[0] as StartSessionParams).policy), admittedScriptPaths: [`${LW}/scripts/lane-sampler.sh`] };
    const sampler = (run: string) => `bash ${LW}/scripts/lane-sampler.sh --parent-run-id ${run} --parent-pid 20275`;
    expect(decideToolUse(samplerPinnedPolicy(policy, sampler(RUN), () => checkout), "Bash", { command: sampler(RUN), run_in_background: true })).toEqual({ decision: "allow", reason: "bash_prefix_allowed" });
    expect(decideToolUse(samplerPinnedPolicy(policy, sampler(OTHER), () => checkout), "Bash", { command: sampler(OTHER), run_in_background: true }).decision).toBe("deny");
  });

  it("the owner's Resume of a paused parallel run links its session at start, before the lane watch's timer", async () => {
    runFile(RUN, "paused");
    linkCoordinator(store, checkout, { parentRunId: RUN, ownerCommand: `/loomwright:automate --resume ${RUN}` }, 499, "mason", NOW);
    const starts: StartSessionParams[] = [];
    enqueueEvent(store, { kind: "message", payload: { agent: "mason", [AUTOMATE_RUN_KEY]: resumeOf(RUN) } }, NOW);
    await loopWith(starts, RESUMED).tick();
    expect(starts).toHaveLength(1);
    expect(linkOf()).toMatchObject({ coordinator_session: RESUMED });
    expect(gate(RESUMED)).toMatchObject({ kind: "ok" });
    expect(gate(499)).toBeUndefined();
  });

  it("a session of a different run is still denied in this run's lane", async () => {
    runFile(OTHER);
    lane(OTHER, "L3");
    launched(600, resumeOf(OTHER));
    linkCoordinator(store, checkout, { parentRunId: OTHER, ownerCommand: `/loomwright:automate --resume ${OTHER}` }, 600, "mason", NOW);
    linkCoordinator(store, checkout, { parentRunId: RUN, ownerCommand: `/loomwright:automate --resume ${RUN}` }, RELAY, "mason", NOW);
    expect(gate(600)).toBeUndefined();
    expect(gate(RELAY, join(lanesRootOf(checkout, OTHER), "L3"))).toBeUndefined();
    expect(gate(RELAY)).toMatchObject({ kind: "ok" });
  });

  it("an unlinked session and a settled link are still denied", () => {
    expect(gate(999)).toBeUndefined();
    linkCoordinator(store, checkout, { parentRunId: RUN, ownerCommand: `/loomwright:automate --resume ${RUN}` }, RELAY, "mason", NOW);
    store.prepare("UPDATE lane_runs SET settled_at = 't'").run();
    expect(gate(RELAY)).toBeUndefined();
  });

  it("links nothing for a sequential run's continuation (not a coordinator)", async () => {
    writeFileSync(join(dir(), `${RUN}.md`), `# Automate Run: ${RUN}\n## Status: running\n## Run Config\n- mode: safe | limit: 43\n## Current\n- item: null | status: null | pr: null | branch: null\n- pause_reason: null\n`);
    launched(RESUMED, resumeOf(RUN));
    const starts: StartSessionParams[] = [];
    relay(resumeOf(RUN));
    await loopWith(starts).tick();
    expect(starts).toHaveLength(1);
    expect(starts[0]?.policy.loomwrightLaneCoordinator).toBeUndefined();
    expect(linkOf()).toBeUndefined();
  });
});
