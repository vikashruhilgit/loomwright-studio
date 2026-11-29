// Phase 8 item 23s: the owner's "Discard attempt" for a Parked or stranded run.
//
//   - AC1: `GET /automate/paused-runs/:run_id/discard-plan` lists exactly what a Discard removes (the attempt's
//     local branch, its remote branch marked for a separate confirm, its run's pending approvals, the janitor rows
//     it acts on) and what it does not (`unsupported`, `refused`), with a `plan_id`, and changes nothing.
//   - AC2: `POST …/discard` recomputes the plan, withdraws the approvals in one transaction, then runs janitor's
//     `act`, the local branch delete (only while it is at the planned sha) and the findings, and records one `automate_attempt_discarded` event.
//   - AC3: `remote: true` alone deletes the remote branch; a failed push is that step's `failed:` outcome.
//   - AC4: a live, queued or unreadable run is refused 409 with nothing changed; an unlisted or retired run is 404.
//   - AC5: the 23r fixture: discard with `remote: true`, then Resume reaches the `automate-run` spawn.
//   - 23s-2: while a Discard runs, `GET /automate/paused-runs` reports every run in its checkout as `blocked:
//     "discard_running"` (ahead of every other block), and stops once it ends.
//   - The owner's conditions (2026-11-28): only the attempt's own branch is ever deleted (the run file's, never
//     state.md's; never the base, `main`, a checked-out branch, one the run file names a PR for, or one a PR head
//     on origin points at); the remote delete needs its own confirm; every delete
//     and janitor act is recorded; no agent session can trigger a discard (owner routes, no tool).
//
// A temp store, a real git checkout with a bare `origin` (no network), and a stand-in for Loomwright's
// `janitor-report.sh` (a bash script that answers from files and logs its calls). Never the SDK or a model.
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agentSettingsPath } from "../src/agents/index.js";
import { decideApproval, holdOrUseGrant, listApprovals } from "../src/approvals/store.js";
import { beginDiscard, endDiscard } from "../src/automate/discard-guard.js";
import { AUTOMATE_RUN_KEY, DISCARD_RECHECK_MS, handleAutomateRun, pullUrlOf } from "../src/automate/launch.js";
import { commentUrlOf } from "../src/automate/owner-comment.js";
import { recordRunRetired } from "../src/automate/retired-runs.js";
import type { ContributedRouteResponse } from "../src/features/contribution.js";
import { SHIPPED_CONTRIBUTIONS } from "../src/features/index.js";
import { ATTEMPT_DISCARDED_EVENT, FINDINGS_DIR, FINDING_FILED_EVENT, discardAttemptPart, discardAttemptRoutes, discardPlanOf, wakeDiscardDeferred } from "../src/gui/discard-attempt.js";
import type { DiscardPlan } from "../src/gui/discard-attempt.js";
import { resumeRoutes } from "../src/gui/paused-runs.js";
import { actJanitor, parseJanitorJson, readJanitor, readSupervisorState, sortJanitorRows } from "../src/loomwright/attempt-leftovers.js";
import type { JanitorRunner } from "../src/loomwright/attempt-leftovers.js";
import type { GitHubClient } from "../src/integrations/types.js";
import { EventLoop, enqueueEvent } from "../src/loop/index.js";
import type { EventSessions } from "../src/loop/types.js";
import type { SessionHandle, SessionRow, StartSessionParams } from "../src/sessions/index.js";
import { Store } from "../src/store/index.js";

const RUN_ID = "automate-2026-11-17-001";
const OTHER_RUN = "automate-2026-11-16-001";
const BRANCH = "feature/cheer-sh";
const ITEM = ".supervisor/requirements/studio/ticket-clickup-86bd3z76t-dd54c20e.md";
const NOW = new Date("2026-11-28T09:00:00.000Z");
const CALLER = { id: 210, agent: "mason", playbook: 5, playbook_version: 2, task_id: null, model: "claude-sonnet-5-5", status: "completed" } as const;

/** The 23r run file: stranded (`running`, no live lock holder), its item on the attempt branch. */
const strandedRun = (branch: string | null = BRANCH, pr: string | null = null): string =>
  [
    "# Automate Run: Studio tickets — cheer.sh",
    "## Status: running",
    "## Queue",
    `- [ ] ${ITEM}`,
    "## Current",
    `- item: ${ITEM} | status: running | pr: ${pr ?? "null"} | branch: ${branch ?? "null"}`,
    "- pause_reason: null",
    "",
  ].join("\n");

/** The 23r sandbox's Supervisor state: still `running`, on a branch that no longer exists. */
const STALE_STATE = ["# Supervisor State", "", "## Session", "- session_id: studio-resume-002", "- branch: feature/add-cheer-sh", "- status: running", "- phase: EXECUTE", "", "## Task", "- title: cheer.sh", ""].join("\n");

let tmp: string;
let store: Store;
let co: string;
let origin: string;
let lw: string;
let nextQueueSession = 0;

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
}

const hasRef = (cwd: string, ref: string): boolean => {
  try {
    git(cwd, "show-ref", "--verify", "--quiet", ref);
    return true;
  } catch {
    return false;
  }
};

function writeRun(text: string, runId = RUN_ID): void {
  mkdirSync(join(co, ".supervisor", "automate"), { recursive: true });
  writeFileSync(join(co, ".supervisor", "automate", `${runId}.md`), text);
}

/** A janitor `--json` row. */
const row = (id: string, what: string, action: string, evidence = "", reason = "its reason"): Record<string, unknown> => ({
  id,
  group: "stale-state",
  what,
  owner: "plugin",
  age_s: 60,
  state: "s",
  evidence,
  action,
  reason,
  alt_action: null,
});

/** What the stand-in janitor's `--json` prints next (and, with `after`, once an `act` ran). */
function janitorReport(rows: readonly Record<string, unknown>[], after?: readonly Record<string, unknown>[]): void {
  const json = (r: readonly Record<string, unknown>[]) => JSON.stringify({ schema_version: 1, primary: co, generated_at: "x", groups: [{ group: "stale-state", title: "Stale", rows: r, notes: [] }], summary: {} });
  writeFileSync(join(lw, "report.json"), json(rows));
  if (after !== undefined) writeFileSync(join(lw, "after.json"), json(after));
}

const janitorCalls = (): string[] => (existsSync(join(lw, "calls.log")) ? readFileSync(join(lw, "calls.log"), "utf8").trim().split("\n") : []);

/**
 * A kernel run session of the run: a launch event (`automate_run`, kind `resume` naming `runId`, or a backlog launch
 * naming none), its `automate-run` step naming the session, and the session row (in the checkout, Loomwright's path).
 */
function runSession(id: number, status: string, runId: string | null = RUN_ID): void {
  const run =
    runId === null
      ? { repo: "o/r", backlog: join(co, ".supervisor", "requirements", "studio", "_BACKLOG.md"), checkout: co, playbook: 5, playbook_version: 2, task: null, source_session: CALLER.id }
      : { kind: "resume", run_id: runId, repo: "o/r", checkout: co, playbook: 5, playbook_version: 2, task: null, source_session: CALLER.id };
  const q = enqueueEvent(store, { kind: "message", payload: { agent: "mason", [AUTOMATE_RUN_KEY]: run } }).id;
  store.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(q);
  store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: id }));
  store.prepare("INSERT INTO sessions (id, agent, status, cwd, loomwright_path) VALUES (?, 'mason', ?, ?, ?)").run(id, status, co, lw);
  nextQueueSession = Math.max(nextQueueSession, id);
}

const approval = (session: number): number =>
  Number(store.prepare("INSERT INTO approvals (requesting_agent, requesting_session, action, payload_json) VALUES ('mason', ?, 'git push', '{}')").run(session).lastInsertRowid);

const approvalStatus = (id: number): string => store.prepare<[number], string>("SELECT status FROM approvals WHERE id = ?").pluck().get(id) as string;

const eventsOf = (kind: string): Record<string, unknown>[] =>
  store
    .prepare<[string], string>("SELECT payload_json FROM events WHERE kind = ? ORDER BY id")
    .pluck()
    .all(kind)
    .map((p) => JSON.parse(p) as Record<string, unknown>);

const pendingQueue = (): number => store.prepare("SELECT COUNT(*) FROM event_queue WHERE status = 'pending'").pluck().get() as number;

async function getPlan(runId = RUN_ID, query: Record<string, string> = { agent: "mason", checkout: co }): Promise<ContributedRouteResponse> {
  const route = discardAttemptRoutes.find((r) => r.method === "GET");
  if (route === undefined) throw new Error("no plan route");
  return route.handler({ params: { run_id: runId }, query, body: undefined, store, now: () => NOW } as never);
}

async function plan(): Promise<DiscardPlan & { blocked: string | null }> {
  const res = await getPlan();
  expect(res.status).toBe(200);
  return res.body as DiscardPlan & { blocked: string | null };
}

async function discard(body: unknown, runId = RUN_ID): Promise<ContributedRouteResponse> {
  const route = discardAttemptRoutes.find((r) => r.method === "POST");
  if (route === undefined) throw new Error("no discard route");
  return route.handler({ params: { run_id: runId }, query: {}, body, store, now: () => NOW } as never);
}

async function resume(): Promise<ContributedRouteResponse> {
  const route = resumeRoutes.find((r) => r.path === "/automate/paused-runs/:run_id/resume");
  if (route === undefined) throw new Error("no resume route");
  return route.handler({ params: { run_id: RUN_ID }, query: {}, body: { agent: "mason", checkout: co }, store, now: () => NOW } as never);
}

/** The event loop with a fake spawner that records each start. */
function loopWith(starts: StartSessionParams[]): EventLoop {
  const sessions: EventSessions = {
    async startSession(params) {
      starts.push(params);
      return { id: 900 + starts.length } as unknown as SessionHandle;
    },
    resumeSession: () => Promise.reject(new Error("unexpected resume")),
    getSession: (id) => (id === CALLER.id ? ({ ...CALLER } as unknown as SessionRow) : (store.prepare("SELECT * FROM sessions WHERE id = ?").get(id) as SessionRow | undefined)),
  };
  return new EventLoop({ store, handlers: { message: handleAutomateRun }, sessions });
}

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "studio-discard-")));
  const dataDir = join(tmp, "data");
  store = new Store({ dataDir });
  // The checkout: `main` with one commit, the attempt branch one commit ahead, `.supervisor/` excluded as Loomwright does.
  co = join(tmp, "studio-sandbox");
  mkdirSync(co);
  execFileSync("git", ["init", "-q", "-b", "main", co]);
  git(co, "config", "user.email", "test@example.invalid");
  git(co, "config", "user.name", "test");
  writeFileSync(join(co, "README.md"), "sandbox\n");
  git(co, "add", "README.md");
  git(co, "commit", "-q", "-m", "init");
  git(co, "checkout", "-q", "-b", BRANCH);
  writeFileSync(join(co, "cheer.sh"), "echo cheer\n");
  git(co, "add", "cheer.sh");
  git(co, "commit", "-q", "-m", "cheer");
  git(co, "checkout", "-q", "main");
  writeFileSync(join(co, ".git", "info", "exclude"), ".supervisor/\n");
  // A bare `origin` holding both branches (cloned, so the fixture itself pushes nothing).
  origin = join(tmp, "origin.git");
  execFileSync("git", ["clone", "-q", "--bare", co, origin]);
  git(co, "remote", "add", "origin", origin);
  git(co, "fetch", "-q", "origin");

  const settings = agentSettingsPath(dataDir, "mason");
  mkdirSync(join(settings, ".."), { recursive: true });
  writeFileSync(settings, JSON.stringify({ model: "claude-sonnet-5-5", permission_mode: "default", tool_policy: { allowedTools: ["Read"], allowedBashPrefixes: [] }, connectors: { github: "write" }, workspaces: [co] }));
  store.prepare("INSERT INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES ('mason', 'Mason', 'crab', 'crew-teal', 'active', 'owner', '{}')").run();
  store.prepare("INSERT INTO playbooks (id, slug, name, owning_agent, intent, version, mode, merge_requirement, status) VALUES (5, 'pb5', 'pb5', 'mason', 'Hand tickets over', 2, 'live', 'none', 'enabled')").run();
  store.prepare("INSERT INTO sessions (id, agent, status, cwd) VALUES (?, 'mason', 'completed', ?)").run(CALLER.id, co);

  // A stand-in for Loomwright's janitor: `--json` prints report.json; `act` logs, prints act.txt, then serves after.json.
  lw = join(tmp, "loomwright");
  mkdirSync(join(lw, "scripts"), { recursive: true });
  const script = join(lw, "scripts", "janitor-report.sh");
  writeFileSync(
    script,
    [
      "#!/usr/bin/env bash",
      `LW=${JSON.stringify(lw)}`,
      'echo "$*" >> "$LW/calls.log"',
      'if [ "$1" = act ]; then [ -f "$LW/act.sleep" ] && sleep "$(cat "$LW/act.sleep")"; [ -f "$LW/act.hook" ] && bash "$LW/act.hook"; cat "$LW/act.txt" 2>/dev/null; [ -f "$LW/after.json" ] && mv "$LW/after.json" "$LW/report.json"; exit 0; fi',
      'cat "$LW/report.json"',
      "",
    ].join("\n"),
  );
  chmodSync(script, 0o755);
  janitorReport([]);
  writeRun(strandedRun());
  nextQueueSession = 0;
});

afterEach(() => {
  store.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe("GET /automate/paused-runs/:run_id/discard-plan (AC1)", () => {
  it("lists the attempt's branch, its remote for a separate confirm, its run's approvals, janitor rows and untracked paths, and changes nothing", async () => {
    runSession(226, "completed");
    const held = approval(226);
    writeFileSync(join(co, ".supervisor", "state.md"), STALE_STATE);
    writeFileSync(join(co, "scratch.txt"), "a scratch file\n");
    janitorReport([
      row("cfgbak-11111111", `config backup of run ${RUN_ID}`, "config-restore", `${co}/.supervisor/automate/${RUN_ID}.config-backup.json`),
      row("lock-22222222", `run lock of ${co}`, "lock-reclaim", `owner automate:${RUN_ID}`),
      row("cfgbak-33333333", "config backup of run automate-2026-11-17-0012", "config-restore"),
      row("wt-44444444", `worktree on ${BRANCH}`, "sweep-apply"),
      row("cfgbak-55555555", `config backup of run ${OTHER_RUN}`, "config-restore"),
    ]);
    const before = { run: readFileSync(join(co, ".supervisor", "automate", `${RUN_ID}.md`)), state: readFileSync(join(co, ".supervisor", "state.md")), events: store.prepare("SELECT COUNT(*) FROM events").pluck().get() };

    const body = await plan();
    expect(body).toMatchObject({
      run_id: RUN_ID,
      agent: "mason",
      checkout: co,
      local_branch: [BRANCH],
      remote_branch: { name: BRANCH, needs_separate_confirm: true },
      approvals: [held],
      leftovers: [
        { id: "cfgbak-11111111", what: `config backup of run ${RUN_ID}`, action: "config-restore" },
        { id: "lock-22222222", what: `run lock of ${co}`, action: "lock-reclaim" },
      ],
      refused: [],
      blocked: null,
    });
    // A run id that only starts with this one's, or another run's row, is not this attempt's.
    expect(body.unsupported).toEqual([
      { id: "wt-44444444", what: `worktree on ${BRANCH}`, reason: "not_acted_by_discard: sweep-apply" },
      { what: ".supervisor/state.md (status: running, branch: feature/add-cheer-sh, session: studio-resume-002)", reason: "no_sanctioned_step" },
      { what: "scratch.txt", reason: "untracked_not_removed" },
    ]);
    expect(body.plan_id).toMatch(/^[0-9a-f]{32}$/);
    // Asking twice gives the same plan.
    expect((await plan()).plan_id).toBe(body.plan_id);

    // Nothing changed: the branch (here and on origin), the approval, the events, Loomwright's files; janitor only read.
    expect(hasRef(co, `refs/heads/${BRANCH}`)).toBe(true);
    expect(hasRef(origin, `refs/heads/${BRANCH}`)).toBe(true);
    expect(approvalStatus(held)).toBe("pending");
    expect(store.prepare("SELECT COUNT(*) FROM events").pluck().get()).toBe(before.events);
    expect(readFileSync(join(co, ".supervisor", "automate", `${RUN_ID}.md`)).equals(before.run)).toBe(true);
    expect(readFileSync(join(co, ".supervisor", "state.md")).equals(before.state)).toBe(true);
    expect(existsSync(join(co, "scratch.txt"))).toBe(true);
    expect(janitorCalls()).toEqual([`--json --root ${co}`, `--json --root ${co}`]);
  });

  it("state.md's branch is never deleted: only the run file's branch is the attempt's; a different one that exists is shown refused not_run_file_branch while its run is open", async () => {
    git(co, "branch", "feature/add-cheer-sh", "main");
    git(origin, "branch", "feature/add-cheer-sh", "main");
    writeFileSync(join(co, ".supervisor", "state.md"), STALE_STATE);
    let body = await plan();
    expect(body).toMatchObject({ local_branch: [BRANCH], remote_branch: { name: BRANCH }, refused: [{ name: "feature/add-cheer-sh", reason: "not_run_file_branch" }] });
    expect((await discard({ agent: "mason", checkout: co, plan_id: body.plan_id, remote: true })).status).toBe(200);
    expect(hasRef(co, "refs/heads/feature/add-cheer-sh")).toBe(true);
    expect(hasRef(origin, "refs/heads/feature/add-cheer-sh")).toBe(true);
    expect(hasRef(co, `refs/heads/${BRANCH}`)).toBe(false);
    // A finished Supervisor run's branch is not shown at all.
    writeFileSync(join(co, ".supervisor", "state.md"), STALE_STATE.replace("- status: running", "- status: completed"));
    body = await plan();
    expect(body.refused).toEqual([]);
  });

  it("a branch a PR's head points at (refs/pull/<n>/head on origin, at its local or origin tip) is refused pr_at_tip, never deleted, from either source", async () => {
    // The review's reproduction: state.md names a hand-made PR branch whose tip is refs/pull/9/head on the bare origin.
    git(co, "branch", "feature/manual-pr", BRANCH);
    git(origin, "branch", "feature/manual-pr", BRANCH);
    git(origin, "update-ref", "refs/pull/9/head", "refs/heads/feature/manual-pr");
    writeFileSync(join(co, ".supervisor", "state.md"), STALE_STATE.replace("feature/add-cheer-sh", "feature/manual-pr"));
    let body = await plan();
    // The run file's branch shares that tip, so it is a PR's branch too.
    expect(body).toMatchObject({ local_branch: [], remote_branch: null, refused: [{ name: BRANCH, reason: "pr_at_tip" }, { name: "feature/manual-pr", reason: "not_run_file_branch" }] });
    expect((await discard({ agent: "mason", checkout: co, plan_id: body.plan_id, remote: true })).status).toBe(200);
    for (const ref of [`refs/heads/${BRANCH}`, "refs/heads/feature/manual-pr"]) {
      expect(hasRef(co, ref), ref).toBe(true);
      expect(hasRef(origin, ref), ref).toBe(true);
    }

    // Only origin's tip is a PR head: the local branch went one commit further, and it is still refused.
    rmSync(join(co, ".supervisor", "state.md"));
    git(co, "checkout", "-q", BRANCH);
    writeFileSync(join(co, "more.sh"), "echo more\n");
    git(co, "add", "more.sh");
    git(co, "commit", "-q", "-m", "more");
    git(co, "checkout", "-q", "main");
    body = await plan();
    expect(body).toMatchObject({ local_branch: [], remote_branch: null, refused: [{ name: BRANCH, reason: "pr_at_tip" }] });

    // A ref that only ends like a PR head is no PR head; neither is a PR's merge ref.
    git(origin, "update-ref", "-d", "refs/pull/9/head");
    git(origin, "update-ref", "refs/pull/9/merge", `refs/heads/${BRANCH}`);
    git(origin, "update-ref", "refs/heads/x/refs/pull/3/head", `refs/heads/${BRANCH}`);
    body = await plan();
    expect(body).toMatchObject({ local_branch: [BRANCH], remote_branch: { name: BRANCH }, refused: [] });
  });

  it("a fork PR's head at the branch's local tip is refused pr_at_tip although origin has no such branch, and remote: true keeps it", async () => {
    // A fork PR: refs/pull/5/head on origin is the local tip, and origin has no branch of that name.
    git(origin, "update-ref", "refs/pull/5/head", git(co, "rev-parse", `refs/heads/${BRANCH}`).trim());
    git(origin, "update-ref", "-d", `refs/heads/${BRANCH}`);
    const body = await plan();
    expect(body).toMatchObject({ local_branch: [], remote_branch: null, refused: [{ name: BRANCH, reason: "pr_at_tip" }] });
    expect((await discard({ agent: "mason", checkout: co, plan_id: body.plan_id, remote: true })).status).toBe(200);
    expect(hasRef(co, `refs/heads/${BRANCH}`)).toBe(true);
    expect(hasRef(origin, "refs/pull/5/head")).toBe(true);
  });

  it("unreadable PR heads refuse the branch (pr_heads_unreadable, fail closed); a checkout with no origin remote has no PR to check", async () => {
    git(co, "remote", "set-url", "origin", join(tmp, "no-such-origin.git"));
    let body = await plan();
    expect(body).toMatchObject({ local_branch: [], remote_branch: null, refused: [{ name: BRANCH, reason: "pr_heads_unreadable" }] });
    expect((await discard({ agent: "mason", checkout: co, plan_id: body.plan_id, remote: false })).status).toBe(200);
    expect(hasRef(co, `refs/heads/${BRANCH}`)).toBe(true);

    git(co, "remote", "remove", "origin");
    body = await plan();
    expect(body).toMatchObject({ local_branch: [BRANCH], remote_branch: null, refused: [] });
    expect(body.unsupported).toContainEqual(expect.objectContaining({ what: `origin ${BRANCH}`, reason: expect.stringMatching(/^remote_unreadable: /) }));
  });

  it("a branch that exists on origin only is still the remote branch; a run file naming no branch lists none", async () => {
    git(co, "branch", "-D", BRANCH);
    expect(await plan()).toMatchObject({ local_branch: [], remote_branch: { name: BRANCH, needs_separate_confirm: true } });
    writeRun(strandedRun(null));
    expect(await plan()).toMatchObject({ local_branch: [], remote_branch: null, refused: [] });
  });

  it("an approval of another run in the same checkout is neither listed nor withdrawn", async () => {
    runSession(226, "completed");
    runSession(240, "completed", OTHER_RUN);
    runSession(250, "completed", null);
    const mine = approval(226);
    const other = approval(240);
    // A backlog launch names no run id: its session's approval is matched by the checkout alone (one checkout drains one run at a time).
    const backlog = approval(250);
    const body = await plan();
    expect(body.approvals).toEqual([mine, backlog]);
    const res = await discard({ agent: "mason", checkout: co, plan_id: body.plan_id, remote: false });
    expect(res.status).toBe(200);
    expect(approvalStatus(mine)).toBe("denied");
    expect(approvalStatus(backlog)).toBe("denied");
    expect(approvalStatus(other)).toBe("pending");
  });

  it("the base branch, main and a branch checked out in a worktree are refused, never deleted", async () => {
    runSession(226, "completed");
    // `main` by name alone: git's fetch set origin/HEAD to it, so drop that, and check out another branch.
    git(co, "remote", "set-head", "origin", "--delete");
    git(co, "checkout", "-q", "-b", "work");
    writeRun(strandedRun("main"));
    let body = await plan();
    expect(body).toMatchObject({ local_branch: [], remote_branch: null, refused: [{ name: "main", reason: "base_branch" }] });
    expect((await discard({ agent: "mason", checkout: co, plan_id: body.plan_id, remote: true })).status).toBe(200);
    expect(hasRef(co, "refs/heads/main")).toBe(true);
    expect(hasRef(origin, "refs/heads/main")).toBe(true);

    // The resolved base: the stored repo policy's default branch.
    const detected = { repo: "o/r", protection: "unprotected", required_reviews: null, required_checks: [], pushers: null, default_branch: "trunk", private: false, read_at: NOW.toISOString() };
    store.prepare("INSERT INTO repo_policies (repo, policy_kind, detected_json) VALUES ('o/r', 'unset', ?)").run(JSON.stringify(detected));
    git(co, "branch", "trunk");
    writeRun(strandedRun("trunk"));
    body = await plan();
    expect(body.refused).toEqual([{ name: "trunk", reason: "base_branch" }]);
    expect((await discard({ agent: "mason", checkout: co, plan_id: body.plan_id, remote: false })).status).toBe(200);
    expect(hasRef(co, "refs/heads/trunk")).toBe(true);

    // The branch origin/HEAD names, even beside a stored default branch.
    git(co, "branch", "develop");
    git(co, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/develop");
    writeRun(strandedRun("develop"));
    body = await plan();
    expect(body.refused).toEqual([{ name: "develop", reason: "base_branch" }]);
    expect((await discard({ agent: "mason", checkout: co, plan_id: body.plan_id, remote: false })).status).toBe(200);
    expect(hasRef(co, "refs/heads/develop")).toBe(true);

    // The attempt branch checked out in a lane worktree.
    git(co, "worktree", "add", "-q", join(tmp, "lane"), BRANCH);
    writeRun(strandedRun());
    body = await plan();
    expect(body).toMatchObject({ local_branch: [], remote_branch: null, refused: [{ name: BRANCH, reason: "checked_out_worktree" }] });
    expect((await discard({ agent: "mason", checkout: co, plan_id: body.plan_id, remote: true })).status).toBe(200);
    expect(hasRef(co, `refs/heads/${BRANCH}`)).toBe(true);
    expect(hasRef(origin, `refs/heads/${BRANCH}`)).toBe(true);

    // Checked out in the checkout itself.
    git(co, "worktree", "remove", "--force", join(tmp, "lane"));
    git(co, "checkout", "-q", BRANCH);
    expect((await plan()).refused).toEqual([{ name: BRANCH, reason: "checked_out" }]);
  });

  it("a branch the run file names a PR for is refused (Studio can't tell that PR is closed), never deleted", async () => {
    writeRun(strandedRun(BRANCH, "https://github.com/o/r/pull/9"));
    const body = await plan();
    expect(body).toMatchObject({ local_branch: [], remote_branch: null, refused: [{ name: BRANCH, reason: "pr_named" }] });
    expect((await discard({ agent: "mason", checkout: co, plan_id: body.plan_id, remote: true })).status).toBe(200);
    expect(hasRef(co, `refs/heads/${BRANCH}`)).toBe(true);
    expect(hasRef(origin, `refs/heads/${BRANCH}`)).toBe(true);
  });

  it("a name git does not take as a branch name, or one that reads as an option, is refused", async () => {
    for (const name of ["--delete", "@{-1}", "a..b"]) {
      writeRun(strandedRun(name));
      expect((await plan()).refused, name).toEqual([{ name, reason: "not_a_branch_name" }]);
    }
  });

  it("a whole-set janitor row is shown under unsupported, never acted", async () => {
    runSession(226, "completed");
    janitorReport([row("wt-44444444", `worktree on ${BRANCH}`, "sweep-apply"), row("wtp-55555555", `prunable worktree of run ${RUN_ID}`, "worktree-prune"), row("lane-6", `lane of ${RUN_ID}`, "lane-remove")]);
    const body = await plan();
    expect(body.leftovers).toEqual([]);
    expect(body.unsupported.filter((u) => u.id !== undefined)).toEqual([
      { id: "wt-44444444", what: `worktree on ${BRANCH}`, reason: "not_acted_by_discard: sweep-apply" },
      { id: "wtp-55555555", what: `prunable worktree of run ${RUN_ID}`, reason: "not_acted_by_discard: worktree-prune" },
      { id: "lane-6", what: `lane of ${RUN_ID}`, reason: "not_acted_by_discard: lane-remove" },
    ]);
    const res = await discard({ agent: "mason", checkout: co, plan_id: body.plan_id, remote: false });
    expect(res.status).toBe(200);
    expect(janitorCalls().some((c) => c.startsWith("act"))).toBe(false);
    expect((res.body as { steps: { step: string }[] }).steps.filter((s) => s.step === "janitor")).toEqual([]);
  });

  it("a matching janitor row with action none is shown as janitor_no_action", async () => {
    runSession(226, "completed");
    janitorReport([row("cfgbak-77777777", `config backup of run ${RUN_ID}`, "none", "", "its run is not done — that run's own RECONCILE restores it")]);
    const body = await plan();
    expect(body.leftovers).toEqual([]);
    expect(body.unsupported).toEqual([{ id: "cfgbak-77777777", what: `config backup of run ${RUN_ID}`, reason: "janitor_no_action: its run is not done — that run's own RECONCILE restores it" }]);
  });

  it("an unreadable janitor report (no jq, no groups, not JSON, a failed run, no Loomwright install) lists no leftovers and one janitor_unreadable", async () => {
    runSession(226, "completed");
    const unreadable = async (): Promise<Record<string, unknown>[]> => {
      const body = await plan();
      expect(body.leftovers).toEqual([]);
      return body.unsupported.filter((u) => u.reason.startsWith("janitor_unreadable")) as unknown as Record<string, unknown>[];
    };
    writeFileSync(join(lw, "report.json"), '{"schema_version":1,"error":"jq not found — janitor-report.sh --json needs jq"}\n');
    expect(await unreadable()).toEqual([{ what: "janitor-report.sh --json", reason: "janitor_unreadable: jq not found — janitor-report.sh --json needs jq" }]);
    writeFileSync(join(lw, "report.json"), '{"schema_version":1}\n');
    expect(await unreadable()).toEqual([{ what: "janitor-report.sh --json", reason: "janitor_unreadable: no groups array" }]);
    writeFileSync(join(lw, "report.json"), "janitor: report only — CI is set; nothing acted on\n");
    expect(await unreadable()).toEqual([{ what: "janitor-report.sh --json", reason: "janitor_unreadable: unparseable output" }]);
    store.prepare("UPDATE sessions SET loomwright_path = NULL").run();
    expect(await unreadable()).toEqual([{ what: "janitor-report.sh --json", reason: "janitor_unreadable: no Loomwright install recorded for a kernel run session in this checkout" }]);
  });

  it("answers 404 for a run that is not listed (or retired) and 400 for a bad id or query", async () => {
    expect((await getPlan(OTHER_RUN)).status).toBe(404);
    expect((await getPlan(RUN_ID, { agent: "ghost", checkout: co })).status).toBe(404);
    expect(await getPlan("../etc")).toEqual({ status: 400, body: { error: "invalid_run_id" } });
    expect(await getPlan(RUN_ID, { agent: "mason" })).toMatchObject({ status: 400, body: { error: "invalid_query" } });
    recordRunRetired(store, { checkout: co, run_id: RUN_ID, items: [] }, NOW.toISOString());
    expect((await getPlan()).status).toBe(404);
    expect(await discardPlanOf(store, "mason", co, RUN_ID)).toEqual({ error: "not_found" });
  });
});

describe("POST /automate/paused-runs/:run_id/discard (AC2-AC4)", () => {
  it("one Discard does exactly the plan, and records every delete and janitor act in one automate_attempt_discarded event", async () => {
    runSession(226, "completed");
    const held = approval(226);
    writeFileSync(join(co, ".supervisor", "state.md"), STALE_STATE);
    janitorReport([row("cfgbak-11111111", `config backup of run ${RUN_ID}`, "config-restore")], []);
    writeFileSync(join(lw, "act.txt"), "janitor: act cfgbak-11111111 — config-restore: restored a from b (backup removed)\njanitor: summary — 0 row(s)\n");
    const tip = git(co, "rev-parse", BRANCH).trim();
    const body = await plan();
    const res = await discard({ agent: "mason", checkout: co, plan_id: body.plan_id, remote: false });
    const finding = join(store.dataDir, FINDINGS_DIR, `2026-11-28-${RUN_ID}-no_sanctioned_step.md`);
    expect(res).toEqual({
      status: 200,
      body: {
        run_id: RUN_ID,
        agent: "mason",
        checkout: co,
        steps: [
          { step: "withdraw", target: String(held), outcome: "done" },
          { step: "janitor", target: "cfgbak-11111111", outcome: "done" },
          { step: "local_branch", target: BRANCH, outcome: "done" },
          { step: "remote_branch", target: BRANCH, outcome: "skipped" },
          { step: "finding", target: finding, outcome: "done" },
        ],
      },
    });
    expect(hasRef(co, `refs/heads/${BRANCH}`)).toBe(false);
    expect(janitorCalls()).toEqual([`--json --root ${co}`, `--json --root ${co}`, `act --confirm --root ${co} cfgbak-11111111`, `--json --root ${co}`]);
    expect(eventsOf(ATTEMPT_DISCARDED_EVENT)).toEqual([
      {
        checkout: co,
        run_id: RUN_ID,
        branch: [{ name: BRANCH, sha: tip, outcome: "done" }],
        remote_deleted: null,
        remote: { name: BRANCH, sha: tip, outcome: "skipped" },
        approvals: [held],
        leftovers: [{ id: "cfgbak-11111111", outcome: "done" }],
        findings: [finding],
      },
    ]);
    // The finding: one inspectable file under the data dir, and one event naming it.
    expect(readFileSync(finding, "utf8")).toContain("    .supervisor/state.md (status: running, branch: feature/add-cheer-sh, session: studio-resume-002)");
    expect(eventsOf(FINDING_FILED_EVENT)).toEqual([{ path: finding, run_id: RUN_ID, checkout: co, kind: "no_sanctioned_step" }]);
  });

  it("remote: false pushes nothing", async () => {
    const body = await plan();
    expect(body.remote_branch).toEqual({ name: BRANCH, sha: git(origin, "rev-parse", BRANCH).trim(), needs_separate_confirm: true });
    expect(body.local_tips).toEqual([{ name: BRANCH, sha: git(co, "rev-parse", BRANCH).trim() }]);
    expect((await discard({ agent: "mason", checkout: co, plan_id: body.plan_id, remote: false })).status).toBe(200);
    expect(hasRef(co, `refs/heads/${BRANCH}`)).toBe(false);
    expect(hasRef(origin, `refs/heads/${BRANCH}`)).toBe(true);
    expect(eventsOf(ATTEMPT_DISCARDED_EVENT)[0]).toMatchObject({ remote_deleted: null, remote: { name: BRANCH, outcome: "skipped" } });
  });

  it("remote: true deletes exactly the plan's remote branch, after the local one; a failed push is that step's failed outcome and the local steps stand", async () => {
    git(origin, "branch", "feature/other", "main");
    let body = await plan();
    let res = await discard({ agent: "mason", checkout: co, plan_id: body.plan_id, remote: true });
    expect((res.body as { steps: unknown[] }).steps).toEqual([
      { step: "local_branch", target: BRANCH, outcome: "done" },
      { step: "remote_branch", target: BRANCH, outcome: "done" },
    ]);
    expect(hasRef(origin, `refs/heads/${BRANCH}`)).toBe(false);
    expect(hasRef(origin, "refs/heads/feature/other")).toBe(true);
    expect(hasRef(origin, "refs/heads/main")).toBe(true);
    expect(eventsOf(ATTEMPT_DISCARDED_EVENT)[0]).toMatchObject({ remote_deleted: BRANCH, remote: { name: BRANCH, outcome: "done" } });

    // origin refuses the delete (as a remote without credentials would refuse the push).
    git(co, "branch", BRANCH, "main");
    git(origin, "branch", BRANCH, "main");
    git(origin, "config", "receive.denyDeletes", "true");
    body = await plan();
    res = await discard({ agent: "mason", checkout: co, plan_id: body.plan_id, remote: true });
    const steps = (res.body as { steps: { step: string; outcome: string }[] }).steps;
    expect(steps[0]).toEqual({ step: "local_branch", target: BRANCH, outcome: "done" });
    expect(steps[1]).toMatchObject({ step: "remote_branch", target: BRANCH });
    expect(steps[1]?.outcome).toMatch(/^failed: /);
    expect(hasRef(co, `refs/heads/${BRANCH}`)).toBe(false);
    expect(hasRef(origin, `refs/heads/${BRANCH}`)).toBe(true);
    expect(eventsOf(ATTEMPT_DISCARDED_EVENT)[1]).toMatchObject({ remote_deleted: null, remote: { name: BRANCH, outcome: steps[1]?.outcome } });
  });

  it("a tip that moved after the owner read the plan changes plan_id: plan_changed, nothing deleted", async () => {
    const body = await plan();
    git(co, "branch", "-f", BRANCH, "main");
    expect(await discard({ agent: "mason", checkout: co, plan_id: body.plan_id, remote: true })).toEqual({ status: 409, body: { error: "plan_changed" } });
    const again = await plan();
    git(origin, "update-ref", `refs/heads/${BRANCH}`, git(origin, "rev-parse", "main").trim());
    expect(await discard({ agent: "mason", checkout: co, plan_id: again.plan_id, remote: true })).toEqual({ status: 409, body: { error: "plan_changed" } });
    expect(hasRef(co, `refs/heads/${BRANCH}`)).toBe(true);
    expect(hasRef(origin, `refs/heads/${BRANCH}`)).toBe(true);
    expect(eventsOf(ATTEMPT_DISCARDED_EVENT)).toEqual([]);
  });

  it("a local tip that moves after the plan is re-checked (mid-Discard) is refused tip_moved, naming both shas, and recorded; the branch stays", async () => {
    runSession(226, "completed");
    janitorReport([row("cfgbak-11111111", `config backup of run ${RUN_ID}`, "config-restore")], []);
    const planned = git(co, "rev-parse", BRANCH).trim();
    const moved = git(co, "rev-parse", "main").trim();
    // The janitor act runs after the POST re-checked the plan and before the branch deletes: the tip moves there.
    writeFileSync(join(lw, "act.hook"), `git -C ${JSON.stringify(co)} branch -f ${BRANCH} main\n`);
    const body = await plan();
    expect(body.local_tips).toEqual([{ name: BRANCH, sha: planned }]);
    const res = await discard({ agent: "mason", checkout: co, plan_id: body.plan_id, remote: true });
    expect(res.status).toBe(200);
    const want = `failed: tip_moved: local ${BRANCH} is at ${moved}, not the planned ${planned}; not deleted`;
    const steps = (res.body as { steps: { step: string; target: string; outcome: string }[] }).steps;
    expect(steps.find((s) => s.step === "local_branch")).toEqual({ step: "local_branch", target: BRANCH, outcome: want });
    // origin's tip did not move, so its own conditional delete goes ahead.
    expect(steps.find((s) => s.step === "remote_branch")).toEqual({ step: "remote_branch", target: BRANCH, outcome: "done" });
    expect(git(co, "rev-parse", BRANCH).trim()).toBe(moved);
    expect(eventsOf(ATTEMPT_DISCARDED_EVENT)[0]).toMatchObject({ branch: [{ name: BRANCH, sha: planned, outcome: want }], remote_deleted: BRANCH });
  });

  it("an origin tip that moves after the plan is re-checked (mid-Discard) is refused tip_moved, naming both shas, and recorded; origin keeps it", async () => {
    runSession(226, "completed");
    janitorReport([row("cfgbak-11111111", `config backup of run ${RUN_ID}`, "config-restore")], []);
    const planned = git(origin, "rev-parse", BRANCH).trim();
    const moved = git(origin, "rev-parse", "main").trim();
    writeFileSync(join(lw, "act.hook"), `git -C ${JSON.stringify(origin)} update-ref refs/heads/${BRANCH} ${moved}\n`);
    const body = await plan();
    expect(body.remote_branch).toEqual({ name: BRANCH, sha: planned, needs_separate_confirm: true });
    const res = await discard({ agent: "mason", checkout: co, plan_id: body.plan_id, remote: true });
    expect(res.status).toBe(200);
    const want = `failed: tip_moved: origin ${BRANCH} is at ${moved}, not the planned ${planned}; not deleted`;
    const steps = (res.body as { steps: { step: string; target: string; outcome: string }[] }).steps;
    expect(steps.find((s) => s.step === "local_branch")).toEqual({ step: "local_branch", target: BRANCH, outcome: "done" });
    expect(steps.find((s) => s.step === "remote_branch")).toEqual({ step: "remote_branch", target: BRANCH, outcome: want });
    expect(git(origin, "rev-parse", BRANCH).trim()).toBe(moved);
    expect(eventsOf(ATTEMPT_DISCARDED_EVENT)[0]).toMatchObject({ remote_deleted: null, remote: { name: BRANCH, sha: planned, outcome: want } });
  });

  it("an origin branch deleted by someone else mid-Discard is refused tip_moved naming none as its current tip", async () => {
    runSession(226, "completed");
    janitorReport([row("cfgbak-11111111", `config backup of run ${RUN_ID}`, "config-restore")], []);
    const planned = git(origin, "rev-parse", BRANCH).trim();
    writeFileSync(join(lw, "act.hook"), `git -C ${JSON.stringify(origin)} update-ref -d refs/heads/${BRANCH}\n`);
    const body = await plan();
    const res = await discard({ agent: "mason", checkout: co, plan_id: body.plan_id, remote: true });
    const steps = (res.body as { steps: { step: string; outcome: string }[] }).steps;
    expect(steps.find((s) => s.step === "remote_branch")?.outcome).toBe(`failed: tip_moved: origin ${BRANCH} is at none, not the planned ${planned}; not deleted`);
    expect(hasRef(origin, `refs/heads/${BRANCH}`)).toBe(false);
  });

  it("withdrawing queues no continuation and starts no session", async () => {
    runSession(226, "completed");
    // 23r: approval 56 was held by session 226, superseded by 227 when the owner resumed the run.
    runSession(227, "completed");
    const held = approval(226);
    const body = await plan();
    expect((await discard({ agent: "mason", checkout: co, plan_id: body.plan_id, remote: false })).status).toBe(200);
    expect(approvalStatus(held)).toBe("denied");
    expect(pendingQueue()).toBe(0);
    expect(store.prepare("SELECT COUNT(*) FROM event_queue WHERE source_ref = ?").pluck().get(`approval:${held}`)).toBe(0);
    const starts: StartSessionParams[] = [];
    await loopWith(starts).tick();
    expect(starts).toEqual([]);
  });

  it("withdrawn rows carry decided_by kernel and withdrawn_for_discard", async () => {
    runSession(226, "completed");
    const held = approval(226);
    const body = await plan();
    expect((await discard({ agent: "mason", checkout: co, plan_id: body.plan_id, remote: false })).status).toBe(200);
    expect(store.prepare("SELECT status, decision, decided_by, decided_at FROM approvals WHERE id = ?").get(held)).toEqual({ status: "denied", decision: "deny", decided_by: "kernel", decided_at: NOW.toISOString() });
    expect(eventsOf("approval_decided")).toEqual([{ id: held, decision: "deny", by: "kernel", action: "git push", withdrawn_for_discard: RUN_ID }]);
    expect(listApprovals(store, { all: true }).find((a) => a.id === held)).toMatchObject({ status: "denied", decided_by: "kernel", withdrawn_for_discard: RUN_ID });
  });

  it("a changed plan answers plan_changed and does nothing", async () => {
    runSession(226, "completed");
    const held = approval(226);
    const body = await plan();
    // A janitor row that names the run appears after the owner read the plan.
    janitorReport([row("cfgbak-11111111", `config backup of run ${RUN_ID}`, "config-restore")]);
    expect(await discard({ agent: "mason", checkout: co, plan_id: body.plan_id, remote: true })).toEqual({ status: 409, body: { error: "plan_changed" } });
    expect(await discard({ agent: "mason", checkout: co, plan_id: "0".repeat(32), remote: false })).toEqual({ status: 409, body: { error: "plan_changed" } });
    expect(hasRef(co, `refs/heads/${BRANCH}`)).toBe(true);
    expect(hasRef(origin, `refs/heads/${BRANCH}`)).toBe(true);
    expect(approvalStatus(held)).toBe("pending");
    expect(janitorCalls().some((c) => c.startsWith("act"))).toBe(false);
    expect(eventsOf(ATTEMPT_DISCARDED_EVENT)).toEqual([]);
    expect(eventsOf("approval_decided")).toEqual([]);
  });

  it("live, queued and unreadable runs are refused 409 with nothing changed; a retired run is 404", async () => {
    runSession(226, "completed");
    const held = approval(226);
    const unchanged = (): void => {
      expect(hasRef(co, `refs/heads/${BRANCH}`)).toBe(true);
      expect(hasRef(origin, `refs/heads/${BRANCH}`)).toBe(true);
      expect(approvalStatus(held)).toBe("pending");
      expect(janitorCalls().some((c) => c.startsWith("act"))).toBe(false);
      expect(eventsOf(ATTEMPT_DISCARDED_EVENT)).toEqual([]);
      expect(existsSync(join(store.dataDir, FINDINGS_DIR))).toBe(false);
    };
    const tryDiscard = async (): Promise<ContributedRouteResponse> => {
      const p = await plan();
      return discard({ agent: "mason", checkout: co, plan_id: p.plan_id, remote: true });
    };
    writeFileSync(join(co, ".supervisor", "state.md"), STALE_STATE);

    // Live: a kernel run session in the checkout has not ended.
    store.prepare("UPDATE sessions SET status = 'running' WHERE id = 226").run();
    expect((await plan()).blocked).toBe("run_live");
    expect(await tryDiscard()).toEqual({ status: 409, body: { error: "run_live" } });
    unchanged();
    store.prepare("UPDATE sessions SET status = 'completed' WHERE id = 226").run();

    // A resume queued, then a continuation queued.
    const resumeQ = enqueueEvent(store, { kind: "message", payload: { agent: "mason", [AUTOMATE_RUN_KEY]: { kind: "resume", run_id: RUN_ID, checkout: co } } }).id;
    expect(await tryDiscard()).toEqual({ status: 409, body: { error: "resume_queued" } });
    store.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(resumeQ);
    const contQ = enqueueEvent(store, { kind: "message", payload: { agent: "mason", [AUTOMATE_RUN_KEY]: { kind: "continue", run_id: RUN_ID, checkout: co } } }).id;
    expect(await tryDiscard()).toEqual({ status: 409, body: { error: "continuation_queued" } });
    store.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(contQ);
    unchanged();

    // Unreadable run state: a run file whose name is no usable run id.
    writeFileSync(join(co, ".supervisor", "automate", "bad name.md"), "# Automate Run: x\n## Status: paused\n");
    expect(await getPlan()).toEqual({ status: 409, body: { error: "run_state_unreadable" } });
    expect(await discard({ agent: "mason", checkout: co, plan_id: "0".repeat(32), remote: true })).toEqual({ status: 409, body: { error: "run_state_unreadable" } });
    rmSync(join(co, ".supervisor", "automate", "bad name.md"));
    unchanged();

    // Not listed, then retired: 404.
    expect(await discard({ agent: "mason", checkout: co, plan_id: "0".repeat(32), remote: false }, OTHER_RUN)).toMatchObject({ status: 404, body: { error: "not_found" } });
    const p = await plan();
    recordRunRetired(store, { checkout: co, run_id: RUN_ID, items: [] }, NOW.toISOString());
    expect(await discard({ agent: "mason", checkout: co, plan_id: p.plan_id, remote: true })).toMatchObject({ status: 404, body: { error: "not_found" } });
    unchanged();
  });

  it("refuses a bad id or body 400, before anything runs", async () => {
    const good = { agent: "mason", checkout: co, plan_id: "x", remote: false };
    expect(await discard(good, "../etc")).toEqual({ status: 400, body: { error: "invalid_run_id" } });
    for (const body of [undefined, null, [], { ...good, remote: "yes" }, { ...good, extra: 1 }, { agent: "mason", checkout: co, plan_id: "x" }, { ...good, plan_id: 1 }]) {
      expect(await discard(body), JSON.stringify(body)).toMatchObject({ status: 400, body: { error: "invalid_body" } });
    }
    expect(janitorCalls()).toEqual([]);
  });

  it("while a Discard runs, a second Discard, a Resume and a Reply of that checkout answer 409 discard_running", async () => {
    runSession(226, "completed");
    janitorReport([row("cfgbak-11111111", `config backup of run ${RUN_ID}`, "config-restore")], []);
    writeFileSync(join(lw, "act.txt"), "janitor: act cfgbak-11111111 — config-restore: restored\n");
    writeFileSync(join(lw, "act.sleep"), "1\n");
    const body = await plan();
    const first = discard({ agent: "mason", checkout: co, plan_id: body.plan_id, remote: false });
    expect(await discard({ agent: "mason", checkout: co, plan_id: body.plan_id, remote: false })).toEqual({ status: 409, body: { error: "discard_running" } });
    expect(await resume()).toEqual({ status: 409, body: { error: "discard_running" } });
    const reply = resumeRoutes.find((r) => r.path === "/automate/paused-runs/:run_id/reply");
    expect(await reply?.handler({ params: { run_id: RUN_ID }, query: {}, body: { agent: "mason", checkout: co, text: "Redo it." }, store, now: () => NOW } as never)).toEqual({
      status: 409,
      body: { error: "discard_running" },
    });
    // The event loop's launch too: a run launch queued for the checkout once the Discard's transaction committed (here
    // a resume, queued directly: the route would refuse it, and one queued before that commit is the Discard's own
    // `resume_queued` refusal) is deferred, not consumed: parked `discard_running` with its step released, starting nothing.
    for (let i = 0; i < 100 && !janitorCalls().some((c) => c.startsWith("act ")); i++) await new Promise((r) => setTimeout(r, 20));
    expect(janitorCalls().some((c) => c.startsWith("act "))).toBe(true);
    const starts: StartSessionParams[] = [];
    const loop = loopWith(starts);
    const queued = enqueueEvent(store, { kind: "message", payload: { agent: "mason", [AUTOMATE_RUN_KEY]: { kind: "resume", run_id: RUN_ID, repo: "o/r", checkout: co, playbook: 5, playbook_version: 2, task: null, source_session: CALLER.id } } }).id;
    expect(await loop.tick()).toMatchObject({ done: 0, parked: 1, failed: 0 });
    expect(starts).toEqual([]);
    expect(store.prepare("SELECT COUNT(*) FROM work_steps WHERE key = ?").pluck().get(`event:${queued}:automate-run`)).toBe(0);
    expect(eventsOf("event_parked")).toEqual([expect.objectContaining({ queue_id: queued, reason: "discard_running" })]);
    // Parked a short while (no hot retry): a second tick during the Discard does not redeliver it.
    expect(await loop.tick()).toMatchObject({ done: 0, parked: 0 });
    expect((await first).status).toBe(200);
    // Once it ended, the deferred launch runs exactly once: the Discard's end woke it.
    expect(await loop.tick()).toMatchObject({ done: 1, failed: 0 });
    expect(starts).toHaveLength(1);
    expect(pendingQueue()).toBe(0);
    expect(await loop.tick()).toMatchObject({ done: 0, parked: 0 });
    expect(starts).toHaveLength(1);
  });

  it("an approval of another run's session decided during a Discard is not voided: its continuation runs exactly once, after the Discard", async () => {
    runSession(226, "completed");
    runSession(240, "completed", OTHER_RUN);
    const held = holdOrUseGrant(store, { agent: "mason", sessionId: 240, action: "git push", payload: { tool: "Bash", command: "git push -u origin feature/other", cwd: co }, tool: "Bash" }, NOW);
    expect(held.kind).toBe("held");
    janitorReport([row("cfgbak-11111111", `config backup of run ${RUN_ID}`, "config-restore")], []);
    writeFileSync(join(lw, "act.txt"), "janitor: act cfgbak-11111111 — config-restore: restored\n");
    writeFileSync(join(lw, "act.sleep"), "1\n");
    const body = await plan();
    expect(body.approvals).toEqual([]);
    const starts: StartSessionParams[] = [];
    const loop = loopWith(starts);
    const first = discard({ agent: "mason", checkout: co, plan_id: body.plan_id, remote: false });
    // Mid-Discard: the owner approves run B's held push. The approval is kept and its continuation queued.
    decideApproval(store, { id: held.id, decision: "once", by: "owner" }, NOW);
    expect(approvalStatus(held.id)).toBe("approved");
    expect(await loop.tick()).toMatchObject({ done: 0, parked: 1, failed: 0 });
    expect(starts).toEqual([]);
    expect((await first).status).toBe(200);
    expect(approvalStatus(held.id)).toBe("approved");
    expect(await loop.tick()).toMatchObject({ done: 1, failed: 0 });
    expect(await loop.tick()).toMatchObject({ done: 0, parked: 0 });
    expect(starts).toHaveLength(1);
    expect(starts[0]).toMatchObject({ continueFrom: 240, cwd: co });
  });

  it("a launch deferred by a Discard the kernel's restart ended (the mark is in memory, nothing woke it) runs once at its not_before", async () => {
    writeRun(strandedRun().replace("## Status: running", "## Status: paused"));
    const mark = beginDiscard(co);
    expect(mark).not.toBeNull();
    let now = Date.now();
    const starts: StartSessionParams[] = [];
    const sessions: EventSessions = {
      async startSession(params) {
        starts.push(params);
        return { id: 900 + starts.length } as unknown as SessionHandle;
      },
      resumeSession: () => Promise.reject(new Error("unexpected resume")),
      getSession: (id) => (id === CALLER.id ? ({ ...CALLER } as unknown as SessionRow) : (store.prepare("SELECT * FROM sessions WHERE id = ?").get(id) as SessionRow | undefined)),
    };
    const loop = () => new EventLoop({ store, handlers: { message: handleAutomateRun }, sessions }, { now: () => new Date(now) });
    enqueueEvent(store, { kind: "message", payload: { agent: "mason", [AUTOMATE_RUN_KEY]: { kind: "resume", run_id: RUN_ID, repo: "o/r", checkout: co, playbook: 5, playbook_version: 2, task: null, source_session: CALLER.id } } });
    expect(await loop().tick()).toMatchObject({ parked: 1 });
    // The restart: the in-memory mark is gone and no Discard end woke the row. A fresh loop runs it at not_before.
    endDiscard(mark as string);
    expect(await loop().tick()).toMatchObject({ done: 0, parked: 0 });
    now += DISCARD_RECHECK_MS + 1_000;
    expect(await loop().tick()).toMatchObject({ done: 1, failed: 0 });
    expect(await loop().tick()).toMatchObject({ done: 0, parked: 0 });
    expect(starts).toHaveLength(1);
  });

  it("a Discard that begins while a launch awaits the owner's comment read defers that launch too; it starts once after", async () => {
    // A paused run (a review launch would otherwise wait for the stranded one) and a fix launch naming the owner's comment.
    writeRun(strandedRun().replace("## Status: running", "## Status: paused"));
    // The repo requires a check, so a launch past the Discard check would write it into the checkout's config.
    const detected = { repo: "o/r", protection: "protected", required_reviews: null, required_checks: ["ci"], pushers: null, default_branch: "main", private: false, read_at: NOW.toISOString() };
    store.prepare("INSERT INTO repo_policies (repo, policy_kind, detected_json) VALUES ('o/r', 'unset', ?)").run(JSON.stringify(detected));
    const config = join(co, ".supervisor", "config.json");
    const handed = (): number => store.prepare("SELECT COUNT(*) FROM events WHERE kind = 'run_required_checks'").pluck().get() as number;
    const url = commentUrlOf(pullUrlOf("o/r", 7), "issue_comment", 11);
    let mark: string | null = null;
    let reads = 0;
    const github = {
      getPullComment: async () => {
        // The owner presses Discard while the first read is in flight.
        if (reads++ === 0) mark = beginDiscard(co);
        return { ok: false, error: "http_error", status: 404 };
      },
    } as unknown as GitHubClient;
    const starts: StartSessionParams[] = [];
    const sessions: EventSessions = {
      async startSession(params) {
        starts.push(params);
        return { id: 900 + starts.length } as unknown as SessionHandle;
      },
      resumeSession: () => Promise.reject(new Error("unexpected resume")),
      getSession: (id) => (id === CALLER.id ? ({ ...CALLER } as unknown as SessionRow) : (store.prepare("SELECT * FROM sessions WHERE id = ?").get(id) as SessionRow | undefined)),
    };
    const loop = new EventLoop({ store, handlers: { message: handleAutomateRun }, sessions, github });
    const queued = enqueueEvent(store, {
      kind: "message",
      payload: { agent: "mason", [AUTOMATE_RUN_KEY]: { kind: "review_pr", repo: "o/r", pr: 7, comment: { kind: "issue_comment", id: 11, url }, checkout: co, playbook: 5, playbook_version: 2, task: null, source_session: CALLER.id } },
    }).id;
    expect(await loop.tick()).toMatchObject({ done: 0, parked: 1, failed: 0 });
    expect(mark).not.toBeNull();
    expect(starts).toEqual([]);
    expect(store.prepare("SELECT COUNT(*) FROM work_steps WHERE key = ?").pluck().get(`event:${queued}:automate-run`)).toBe(0);
    // Nothing was written into the checkout the Discard is clearing.
    expect(existsSync(config)).toBe(false);
    expect(handed()).toBe(0);
    endDiscard(mark as unknown as string);
    expect(wakeDiscardDeferred(store, new Date().toISOString())).toBe(1);
    // The redelivery reads the comment again (no Discard now) and starts the fix once.
    expect(await loop.tick()).toMatchObject({ done: 1, failed: 0 });
    expect(await loop.tick()).toMatchObject({ done: 0, parked: 0 });
    expect(starts).toHaveLength(1);
    expect(reads).toBe(2);
    expect(starts[0]?.prompt).toBe(`/loomwright:review-pr ${pullUrlOf("o/r", 7)}`);
    // The redelivery hands the checks over once the Discard has ended.
    expect(JSON.parse(readFileSync(config, "utf8"))).toMatchObject({ required_checks: ["ci"] });
    expect(handed()).toBe(1);
  });

  it("a finding is written once and never overwritten; shown-only items are never filed", async () => {
    writeFileSync(join(co, ".supervisor", "state.md"), STALE_STATE);
    writeFileSync(join(co, "scratch.txt"), "x\n");
    runSession(226, "completed");
    janitorReport([row("wt-1", `worktree on ${BRANCH}`, "sweep-apply"), row("cfgbak-2", `config backup of run ${RUN_ID}`, "none")]);
    expect((await discard({ agent: "mason", checkout: co, plan_id: (await plan()).plan_id, remote: false })).status).toBe(200);
    const dir = join(store.dataDir, FINDINGS_DIR);
    expect(readdirSync(dir)).toEqual([`2026-11-28-${RUN_ID}-no_sanctioned_step.md`]);
    const first = readFileSync(join(dir, `2026-11-28-${RUN_ID}-no_sanctioned_step.md`));
    const again = await discard({ agent: "mason", checkout: co, plan_id: (await plan()).plan_id, remote: false });
    expect((again.body as { steps: { step: string; outcome: string }[] }).steps.filter((s) => s.step === "finding")).toEqual([{ step: "finding", target: join(dir, `2026-11-28-${RUN_ID}-no_sanctioned_step.md`), outcome: "skipped" }]);
    expect(readFileSync(join(dir, `2026-11-28-${RUN_ID}-no_sanctioned_step.md`)).equals(first)).toBe(true);
    expect(eventsOf(FINDING_FILED_EVENT)).toHaveLength(1);
    expect(eventsOf(ATTEMPT_DISCARDED_EVENT)[1]).toMatchObject({ findings: [] });
    // The scratch file is shown, never removed.
    expect(existsSync(join(co, "scratch.txt"))).toBe(true);
  });

  it("no agent session can trigger a discard: owner routes only, no tool, none unauthenticated", () => {
    expect(discardAttemptPart.tools).toEqual([]);
    expect(discardAttemptPart.routes.map((r) => `${r.method} ${r.path}`)).toEqual(["GET /automate/paused-runs/:run_id/discard-plan", "POST /automate/paused-runs/:run_id/discard"]);
    expect(discardAttemptPart.routes.some((r) => r.unauthenticated === true)).toBe(false);
    const tools = SHIPPED_CONTRIBUTIONS.flatMap((c) => c.tools ?? []).map((t) => t.name);
    expect(tools.filter((name) => /discard/i.test(name))).toEqual([]);
  });
});

describe("janitor's act, read from its output (AC2)", () => {
  const ROWS = [row("cfgbak-1", `config backup of run ${RUN_ID}`, "config-restore"), row("lock-2", `run lock, owner automate:${RUN_ID}`, "lock-reclaim")];
  const runner = (act: string, after: readonly Record<string, unknown>[], calls: string[] = []): JanitorRunner => {
    return async (_script, args) => {
      calls.push(args.join(" "));
      if (args[0] === "act") return act;
      return JSON.stringify({ schema_version: 1, groups: [{ group: "g", rows: after }] });
    };
  };

  it("act runs exactly the listed ids, and a refused line is failed", async () => {
    runSession(226, "completed");
    janitorReport([...ROWS, row("cfgbak-3", `config backup of run ${OTHER_RUN}`, "config-restore")], [row("cfgbak-1", "x", "config-restore"), row("cfgbak-3", "y", "config-restore")]);
    writeFileSync(
      join(lw, "act.txt"),
      [
        "janitor: refused cfgbak-1 — not in the fresh report (its state changed or it is gone; re-run /janitor)",
        "janitor: act lock-2 — lock-reclaim: reclaimed and released the lock of x (was: LOCKED); status now: UNLOCKED",
        "janitor: summary — 2 row(s)",
        "",
      ].join("\n"),
    );
    const body = await plan();
    expect(body.leftovers.map((l) => l.id)).toEqual(["cfgbak-1", "lock-2"]);
    const res = await discard({ agent: "mason", checkout: co, plan_id: body.plan_id, remote: false });
    expect(janitorCalls().filter((c) => c.startsWith("act"))).toEqual([`act --confirm --root ${co} cfgbak-1 lock-2`]);
    expect((res.body as { steps: { step: string }[] }).steps.filter((s) => s.step === "janitor")).toEqual([
      { step: "janitor", target: "cfgbak-1", outcome: "failed: not in the fresh report (its state changed or it is gone; re-run /janitor)" },
      { step: "janitor", target: "lock-2", outcome: "done" },
    ]);
    expect(eventsOf(ATTEMPT_DISCARDED_EVENT)[0]?.leftovers).toEqual([
      { id: "cfgbak-1", outcome: "failed: not in the fresh report (its state changed or it is gone; re-run /janitor)" },
      { id: "lock-2", outcome: "done" },
    ]);
  });

  it("an act line reading config-restore: failed comes out failed, not done", async () => {
    // The row is still listed afterwards, as it would be after a failed restore.
    const out = await actJanitor("/lw/scripts/janitor-report.sh", co, ["cfgbak-1"], runner("janitor: act cfgbak-1 — config-restore: failed (nothing else tried)\n", ROWS));
    expect(out).toEqual([{ id: "cfgbak-1", outcome: "failed: config-restore: failed (nothing else tried)" }]);
    const lock = await actJanitor("/lw/scripts/janitor-report.sh", co, ["lock-2"], runner("janitor: act lock-2 — lock-reclaim: acquire refused (held); nothing else tried\n", ROWS));
    expect(lock).toEqual([{ id: "lock-2", outcome: "failed: lock-reclaim: acquire refused (held); nothing else tried" }]);
  });

  it("an act line is done only once a fresh read no longer lists the row; a report-only or missing line is skipped", async () => {
    const calls: string[] = [];
    const still = await actJanitor("/s", co, ["cfgbak-1", "lock-2"], runner("janitor: act cfgbak-1 — config-restore: restored\njanitor: act lock-2 — lock-reclaim: reclaimed\n", [ROWS[0] as Record<string, unknown>], calls));
    expect(still).toEqual([
      { id: "cfgbak-1", outcome: "failed: row_still_listed" },
      { id: "lock-2", outcome: "done" },
    ]);
    expect(calls).toEqual([`act --confirm --root ${co} cfgbak-1 lock-2`, `--json --root ${co}`]);
    // `CI` set: act prints one report-only line and acts on nothing.
    const ci = await actJanitor("/s", co, ["cfgbak-1"], runner("janitor: report only — CI is set; nothing acted on\n", ROWS));
    expect(ci).toEqual([{ id: "cfgbak-1", outcome: "skipped" }]);
    expect(await actJanitor("/s", co, ["cfgbak-1"], runner("", ROWS))).toEqual([{ id: "cfgbak-1", outcome: "skipped" }]);
    // A refusal of the whole call (no id), a run that fails, and a re-read that fails.
    expect(await actJanitor("/s", co, ["cfgbak-1"], runner("janitor: refused — not a git checkout (/x); nothing acted on\n", ROWS))).toEqual([
      { id: "cfgbak-1", outcome: "failed: not a git checkout (/x); nothing acted on" },
    ]);
    const failing: JanitorRunner = async () => {
      throw Object.assign(new Error("Command failed"), { stderr: "usage: janitor-report.sh …\n" });
    };
    expect(await actJanitor("/s", co, ["cfgbak-1"], failing)).toEqual([{ id: "cfgbak-1", outcome: "failed: act_failed: usage: janitor-report.sh …" }]);
    const rereadFails: JanitorRunner = async (_s, args) => (args[0] === "act" ? "janitor: act cfgbak-1 — config-restore: restored\n" : "not json");
    expect(await actJanitor("/s", co, ["cfgbak-1"], rereadFails)).toEqual([{ id: "cfgbak-1", outcome: "failed: janitor_unreadable: unparseable output" }]);
    expect(await actJanitor("/s", co, [], failing)).toEqual([]);
  });

  it("reads --json defensively and matches a row only by a whole run id or branch name", async () => {
    expect(parseJanitorJson('{"schema_version":1,"error":"jq not found"}')).toEqual({ ok: false, why: "jq not found" });
    expect(parseJanitorJson("[]")).toEqual({ ok: false, why: "unparseable output" });
    expect(parseJanitorJson('{"groups":[{"rows":[{"id":"a","action":"none"},{"id":1},null,"x"]},null]}')).toEqual({ ok: true, rows: [{ id: "a", what: "", action: "none", evidence: "", reason: "" }] });
    const timeout: JanitorRunner = async () => {
      throw Object.assign(new Error("spawnSync bash ETIMEDOUT"), { killed: true, signal: "SIGTERM" });
    };
    expect(await readJanitor("/s", co, timeout)).toEqual({ ok: false, why: "timeout" });
    const rows = [
      { id: "a", what: `config backup of run ${RUN_ID}`, action: "config-restore", evidence: "", reason: "" },
      { id: "b", what: `config backup of run ${RUN_ID}9`, action: "config-restore", evidence: "", reason: "" },
      { id: "c", what: "worktree", action: "sweep-apply", evidence: `branch ${BRANCH}-2`, reason: "" },
      { id: "d", what: "worktree", action: "sweep-apply", evidence: `branch ${BRANCH}; clean`, reason: "" },
    ];
    expect(sortJanitorRows(rows, [RUN_ID, BRANCH])).toEqual({
      leftovers: [{ id: "a", what: `config backup of run ${RUN_ID}`, action: "config-restore" }],
      unsupported: [{ id: "d", what: "worktree", reason: "not_acted_by_discard: sweep-apply" }],
    });
  });

  it("reads state.md's Session block and never writes it", () => {
    expect(readSupervisorState(co)).toBe("absent");
    writeFileSync(join(co, ".supervisor", "state.md"), STALE_STATE);
    expect(readSupervisorState(co)).toEqual({ status: "running", branch: "feature/add-cheer-sh", session_id: "studio-resume-002" });
    writeFileSync(join(co, ".supervisor", "state.md"), "# Supervisor State\n## Session\n- branch: \n- status: completed\n");
    expect(readSupervisorState(co)).toEqual({ status: "completed", branch: null, session_id: null });
    rmSync(join(co, ".supervisor", "state.md"));
    mkdirSync(join(co, ".supervisor", "state.md"));
    expect(readSupervisorState(co)).toBe("unreadable");
  });
});

describe("the 23r fixture (AC5)", () => {
  it("23r fixture: discard then resume reaches the automate-run spawn with no attempt branch", async () => {
    // The attempt: stranded run file naming the branch, local and on origin; approval 56's twin held by session
    // 226, which a later Resume (227) superseded; the stale Supervisor state.md; a source launch to attribute to.
    const source = enqueueEvent(store, {
      kind: "message",
      payload: { agent: "mason", [AUTOMATE_RUN_KEY]: { repo: "o/r", backlog: join(co, ".supervisor", "requirements", "studio", "_BACKLOG.md"), checkout: co, playbook: 5, playbook_version: 2, task: null, source_session: CALLER.id } },
    }).id;
    store.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(source);
    runSession(226, "completed");
    runSession(227, "completed");
    const held = approval(226);
    writeFileSync(join(co, ".supervisor", "state.md"), STALE_STATE);
    const runFile = join(co, ".supervisor", "automate", `${RUN_ID}.md`);
    const before = { run: readFileSync(runFile), state: readFileSync(join(co, ".supervisor", "state.md")) };
    const starts: StartSessionParams[] = [];
    const loop = loopWith(starts);

    const body = await plan();
    expect(body).toMatchObject({ local_branch: [BRANCH], remote_branch: { name: BRANCH }, approvals: [held], refused: [] });
    const res = await discard({ agent: "mason", checkout: co, plan_id: body.plan_id, remote: true });
    expect(res.status).toBe(200);

    // No attempt branch, here or on origin; no pending approval of the run; no session started by the discard.
    expect(hasRef(co, `refs/heads/${BRANCH}`)).toBe(false);
    expect(hasRef(origin, `refs/heads/${BRANCH}`)).toBe(false);
    expect(store.prepare("SELECT COUNT(*) FROM approvals WHERE status = 'pending'").pluck().get()).toBe(0);
    await loop.tick();
    expect(starts).toEqual([]);

    // The next Resume reaches the automate-run spawn, in a checkout with no tracked change.
    expect((await resume()).status).toBe(200);
    expect(await loop.tick()).toMatchObject({ done: 1, failed: 0 });
    expect(starts.map((s) => ({ prompt: s.prompt, cwd: s.cwd }))).toEqual([{ prompt: `/loomwright:automate --resume ${RUN_ID} --inline-phases`, cwd: co }]);
    expect(git(co, "status", "--porcelain", "--untracked-files=no")).toBe("");
    // Loomwright's files are byte for byte as they were.
    expect(readFileSync(runFile).equals(before.run)).toBe(true);
    expect(readFileSync(join(co, ".supervisor", "state.md")).equals(before.state)).toBe(true);
  });
});

describe("GET /automate/paused-runs while a Discard runs (23s-2)", () => {
  const pausedRun = (): string => strandedRun().replace("## Status: running", "## Status: paused");

  /** The list's `blocked` and `resume_at` per run, in the order it serves them. */
  async function listed(): Promise<{ checkout: string; run_id: string; blocked: string | null; resume_at: string | null }[]> {
    const route = resumeRoutes.find((r) => r.method === "GET" && r.path === "/automate/paused-runs");
    if (route === undefined) throw new Error("no list route");
    const res = await route.handler({ params: {}, query: {}, body: undefined, store, now: () => NOW } as never);
    expect(res.status).toBe(200);
    const body = res.body as { runs: { checkout: string; run_id: string; blocked: string | null; resume_at: string | null }[]; unreadable: unknown[] };
    expect(body.unreadable).toEqual([]);
    return body.runs.map(({ checkout, run_id, blocked, resume_at }) => ({ checkout, run_id, blocked, resume_at }));
  }

  it("every run in the checkout a Discard is clearing reads discard_running, ahead of no_kernel_run; another checkout's runs do not; the next read after it ends no longer does", async () => {
    // Checkout `co`: two paused runs and (for now) no kernel run, so each reads `no_kernel_run` without the mark.
    writeRun(pausedRun());
    writeRun(pausedRun(), OTHER_RUN);
    // A second checkout of the same crew member, with a run of the same id and a kernel run to attribute it to.
    const co2 = join(tmp, "other-sandbox");
    mkdirSync(join(co2, ".supervisor", "automate"), { recursive: true });
    writeFileSync(join(co2, ".supervisor", "automate", `${RUN_ID}.md`), pausedRun());
    const settings = agentSettingsPath(store.dataDir, "mason");
    writeFileSync(settings, JSON.stringify({ ...JSON.parse(readFileSync(settings, "utf8")), workspaces: [co, co2] }));
    const launch = enqueueEvent(store, {
      kind: "message",
      payload: { agent: "mason", [AUTOMATE_RUN_KEY]: { repo: "o/r", backlog: join(co2, ".supervisor", "requirements", "studio", "_BACKLOG.md"), checkout: co2, playbook: 5, playbook_version: 2, task: null, source_session: CALLER.id } },
    }).id;
    store.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(launch);
    const view = (checkout: string, run_id: string, blocked: string | null) => ({ checkout, run_id, blocked, resume_at: null });

    expect(await listed()).toEqual([view(co, OTHER_RUN, "no_kernel_run"), view(co, RUN_ID, "no_kernel_run"), view(co2, RUN_ID, null)]);
    const mark = beginDiscard(co);
    expect(mark).not.toBeNull();
    try {
      // Every run in `co` (one with no kernel run, which would read `no_kernel_run`), and `co2` unchanged.
      expect(await listed()).toEqual([view(co, OTHER_RUN, "discard_running"), view(co, RUN_ID, "discard_running"), view(co2, RUN_ID, null)]);
      // With a kernel run in `co` too: still `discard_running`, never `null`.
      runSession(226, "completed");
      expect(await listed()).toEqual([view(co, OTHER_RUN, "discard_running"), view(co, RUN_ID, "discard_running"), view(co2, RUN_ID, null)]);
    } finally {
      endDiscard(mark as string);
    }
    // The mark released: the next read reports what holds without it.
    expect(await listed()).toEqual([view(co, OTHER_RUN, null), view(co, RUN_ID, null), view(co2, RUN_ID, null)]);
  });
});
