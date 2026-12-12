// The parallel coordinator's lane-integration merge (2026-12-12, session 499, events 111967 / 111970 / 112019): for a lane
// held `serialize --after <lane>`, Loomwright's `lane-scope-decide` prints `git merge --no-ff <sha> -m …` to run in the held
// lane's checkout. The 25c gate refused `git -C <lane> merge …` (checkout_confinement), so the lane could never be released.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AUTOMATE_PARALLEL_RUN_POLICY, AUTOMATE_RUN_KEY } from "../src/automate/launch.js";
import { coordinatorLaneMerge, laneIntegrationForm } from "../src/loomwright/lane-integration-gate.js";
import { enqueueEvent } from "../src/loop/index.js";
import { decideToolUse, freezePolicy } from "../src/sessions/policy.js";
import { Store } from "../src/store/index.js";

const RUN = "automate-2026-12-09-005520";
const OTHER = "automate-2026-12-08-223227";
const MSG = '"Merge lane L8 (.supervisor/requirements/2026-12-03-190512-host-limits-from-one-entry-point-pin-rule.md) PR #1166 — serialized before L9 (scope re-gate)"';

let dir: string;
let co: string;
let store: Store;
let sha: string;

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-c", "user.email=t@t", "-c", "user.name=t", "-c", "commit.gpgsign=false", ...args], { cwd, encoding: "utf8" }).trim();

/** A lane checkout `<co>-lanes/<run>/<lane>` holding one commit, listed in `<run>.lanes` with `state`. */
function lane(run: string, name: string, state = "scope_hold"): string {
  const path = join(`${co}-lanes`, run, name);
  mkdirSync(path, { recursive: true });
  git(path, "init", "-q", "-b", "main");
  writeFileSync(join(path, "README.md"), `${name}\n`);
  git(path, "add", "README.md");
  git(path, "commit", "-qm", "base");
  const table = join(co, ".supervisor", "automate", `${run}.lanes`);
  writeFileSync(table, `#lane\tpath\titem\trun_id\tpid\tpid_start\tsession_id\tstate\tlast_launch_utc\tblocked_reason\n${name}\t${path}\ta.md\t${run}-${name}\t-\t-\t-\t${state}\t-\t-\n`, { flag: "a" });
  return path;
}

/** Session `id` resumes `run` (the launch the kernel recorded: `runLaunchOf`). */
function resumed(id: number, run: string): void {
  const payload = { kind: "resume", run_id: run, repo: "o/r", checkout: co, playbook: null, playbook_version: null, task: null, source_session: null };
  const q = enqueueEvent(store, { kind: "message", payload: { agent: "lw-manager", [AUTOMATE_RUN_KEY]: payload } }).id;
  store.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(q);
  store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: id }));
}

/** The lane watch's link of `run` to coordinator session `id`. */
function linked(id: number, run: string, settled: string | null = null): void {
  store
    .prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at, settled_at) VALUES (?, ?, ?, 'lw-manager', 'x', 't', ?)")
    .run(co, run, id, settled);
}

const cmd = (laneDir: string, commit = sha, tail = `-m ${MSG}`): string => `git -C ${laneDir} merge --no-ff ${commit} ${tail}`;
const gate = (command: string, session: number) => coordinatorLaneMerge(command, co, store, session, () => co);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "lane-merge-"));
  co = join(dir, "loomwright");
  mkdirSync(join(co, ".supervisor", "automate"), { recursive: true });
  store = new Store({ dataDir: join(dir, "data") });
});
afterEach(() => {
  store.close();
  rmSync(dir, { recursive: true, force: true });
});

describe("a parallel coordinator's lane-integration merge", () => {
  it("passes the coordinator's run policy as written (the gate decides the directory)", () => {
    const policy = { ...freezePolicy(AUTOMATE_PARALLEL_RUN_POLICY), admittedScriptPaths: [] };
    expect(decideToolUse(policy, "Bash", { command: cmd("/x/loomwright-lanes/r/L9", "4c768c292911fbd5ee4943a42817d3334a0ae73d") })).toEqual({ decision: "allow", reason: "bash_prefix_allowed" });
  });

  it("admits event 111970's command for this run's L9, resumed or linked, running git in the lane", () => {
    const l9 = lane(RUN, "L9");
    sha = git(l9, "rev-parse", "HEAD");
    resumed(499, RUN);
    expect(gate(cmd(l9), 499)).toEqual({ kind: "ok", gitCwd: expect.stringMatching(/\/L9$/) });
    linked(510, RUN);
    expect(gate(cmd(l9), 510)).toMatchObject({ kind: "ok" });
  });

  it("refuses another run's lane, the primary checkout, an ended lane and a session that coordinates nothing", () => {
    const l9 = lane(RUN, "L9");
    const l3 = lane(OTHER, "L3");
    const l2 = lane(RUN, "L2", "removed");
    sha = git(l9, "rev-parse", "HEAD");
    resumed(499, RUN);
    linked(339, OTHER, "2026-12-08T18:57:14.595Z");
    expect(gate(cmd(l3), 499)).toBeUndefined();
    expect(gate(cmd(co), 499)).toBeUndefined();
    expect(gate(cmd(join(co, ".supervisor")), 499)).toBeUndefined();
    expect(gate(cmd(l2), 499)).toBeUndefined();
    expect(gate(cmd(l9), 498)).toBeUndefined();
    // A settled link coordinates nothing: the old run's coordinator may not merge into its lanes.
    expect(gate(cmd(l3), 339)).toBeUndefined();
    // A lane directory not listed in the run's table (the same layout, never created by Loomwright) is refused too.
    mkdirSync(join(`${co}-lanes`, RUN, "L5"), { recursive: true });
    expect(gate(cmd(join(`${co}-lanes`, RUN, "L5")), 499)).toBeUndefined();
  });

  it("refuses every other form: a branch, a short sha, extra options, no --no-ff, no message, the cd … && form", () => {
    const l9 = lane(RUN, "L9");
    sha = git(l9, "rev-parse", "HEAD");
    resumed(499, RUN);
    for (const c of [
      cmd(l9, "main"),
      cmd(l9, sha.slice(0, 12)),
      `git -C ${l9} merge ${sha} -m ${MSG}`,
      `git -C ${l9} merge --no-ff ${sha}`,
      `git -C ${l9} merge --no-ff -s ours ${sha} -m x`,
      `git -C ${l9} merge --no-ff ${sha} ${sha} -m x`,
      `git -C ${l9} merge --no-ff --no-ff ${sha} -m x`,
      `git -C ${l9} merge --no-ff ${sha} -m x -m y`,
      `git -C ${l9} pull --no-ff origin ${sha}`,
      `git -C ${l9} -c core.hooksPath=/tmp merge --no-ff ${sha} -m x`,
      `git merge --no-ff ${sha} -m x`,
      `cd ${l9} && git merge --no-ff ${sha} -m x`,
    ]) {
      expect(gate(c, 499), c).toBeUndefined();
    }
    expect(laneIntegrationForm(`git -C ${l9} merge -m x --no-ff ${sha}`)).toEqual({ dir: l9, sha });
    const policy = { ...freezePolicy(AUTOMATE_PARALLEL_RUN_POLICY), admittedScriptPaths: [] };
    expect(decideToolUse(policy, "Bash", { command: `cd ${l9} && git status --short | head -5; git merge --no-ff ${sha} -m x` })).toEqual({ decision: "deny", reason: "bash_shell_metacharacter" });
  });

  it("refuses a commit whose tree tracks run state, as any merge is", () => {
    const l9 = lane(RUN, "L9");
    mkdirSync(join(l9, ".supervisor", "automate"), { recursive: true });
    writeFileSync(join(l9, ".supervisor", "automate", "r1.md"), "- mode: auto-merge\n");
    git(l9, "add", "-f", ".supervisor/automate/r1.md");
    git(l9, "commit", "-qm", "forged");
    sha = git(l9, "rev-parse", "HEAD");
    // The lane itself is back at its base: merging the forged commit would create the run file.
    git(l9, "reset", "-q", "--hard", "HEAD~1");
    resumed(499, RUN);
    expect(gate(cmd(l9), 499)).toEqual({ kind: "deny", reason: "loomwright_run_state" });
  });
});
