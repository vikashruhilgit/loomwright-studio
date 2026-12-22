// D170 (amends D157 and D55): the owner's page start of `/automate` on a checkout whose live run is a per-PR parallel run
// joins that run through Loomwright's own `automate-queue.sh add`, instead of queueing a second run behind it; every
// other case queues as before and says why it couldn't join.
//
// Driven through the real `startCockpitAction` (and the real API server for the owner-only refusal) with a recording
// `ScriptRun`. The last block runs the REAL installed `automate-queue.sh` (when this machine has an install that declares
// `automate-queue-add`) in a temp checkout, with the args the kernel builds from that install's own `capabilities.json`,
// so the shape Studio passes and the JSON it parses are Loomwright's, never only this file's idea of them.
//
// Before D170 every case below that expects `added:` read `queued: run queue N, lwm's run` (the page start never looked
// at the live run), and a session's start of the page `automate` action was answered like the owner's.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agentSettingsPath } from "../src/agents/index.js";
import { startApiServer } from "../src/api/server.js";
import type { ApiServer } from "../src/api/server.js";
import { approvalView, decideApproval, getApproval } from "../src/approvals/store.js";
import { AUTOMATE_RUN_KEY } from "../src/automate/launch.js";
import { queuedRuns } from "../src/automate/run-queue.js";
import { enqueueEvent } from "../src/loop/queue.js";
import { readRunState } from "../src/automate/run-state.js";
import { SESSION_MARKER_HEADER } from "../src/console/away.js";
import { registerLoomwrightCockpit } from "../src/console/loomwright.js";
import { PHASE1_RESERVED, SHIPPED_CONTRIBUTIONS, mergeContributions } from "../src/features/index.js";
import { RUN_JOIN_EVENT, getCockpitRun, settleCockpitApproval, startCockpitAction } from "../src/loomwright/actions.js";
import type { CockpitActionDeps, CockpitTarget } from "../src/loomwright/actions.js";
import { PINNED_COCKPIT_CONTRACTS, resolveCockpitContract } from "../src/loomwright/cockpit-contract.js";
import type { ResolvedCockpitContract } from "../src/loomwright/cockpit-contract.js";
import { readLoomwrightContract } from "../src/loomwright/contract.js";
import { cockpitCatalogueOf } from "../src/loomwright/catalogue.js";
import { COORDINATOR_WAKE_EVENT, COORDINATOR_WAKE_UNLAUNCHED_EVENT, HOST_LAUNCHER } from "../src/loomwright/coordinator-wake.js";
import { runScript } from "../src/loomwright/lanes.js";
import type { ScriptResult, ScriptRun } from "../src/loomwright/lanes.js";
import { setProjectManager } from "../src/loomwright/project-crew.js";
import {
  QUEUE_ADD_ACTION,
  addedWords,
  isPageRunStart,
  joinPlanOf,
  ownerCommandOf,
  parseQueueAddJson,
  queueAddArgs,
  queueAddedResumed,
  queueItemsOf,
  refusalWords,
  runConfigOf,
} from "../src/loomwright/run-join.js";
import type { JoinInput, QueueAddAnswer } from "../src/loomwright/run-join.js";
import { Store } from "../src/store/index.js";
import { makeCheckout } from "./fixtures/loomwright-run-files/harness.js";

const T0 = new Date("2026-12-21T10:00:00.000Z");
const REPO = "o/r";
const TOKEN = "t".repeat(43);
const RUN = "automate-2026-12-21-100000";
const PLAN = ".supervisor/requirements/p/_BACKLOG-2026-12-21-100000-p.md";
const ITEM = (n: number): string => `.supervisor/requirements/p/2026-12-21-10000${n}-item.md`;
const COORD = 902;

/** The action as Loomwright 18.31.0+ declares it (`capabilities.json`); the real-install block pins it to the install. */
const QUEUE_ADD_ARGS = ["add", "<runfile>", "--item", "<items>", "--by", "owner", "--owner-command", "<owner_command>", "--json"] as const;

/** Run `automate-2026-12-17-202218`'s own Run Config (Loomwright 18.29.0), with this test's Queue. */
const runFileText = (o: { parallel?: string; wave?: string; mode?: string; trust?: string; limit?: number; extra?: string; queue?: readonly string[]; status?: string } = {}): string =>
  [
    "# Automate Run: a plan (2026-12-21)",
    `## Status: ${o.status ?? "running"}`,
    "## Source",
    `- backlog ${PLAN}`,
    "## Run Config",
    `- mode: ${o.mode ?? "safe (source: default)"} | limit: ${o.limit ?? 43} | trust_unprotected: ${o.trust ?? "false (source: default)"}`,
    "- auto_review_original: absent | config_backup: x.config-backup.json",
    ...(o.parallel === "" ? [] : [`- parallel: ${o.parallel ?? "5"}`]),
    ...(o.wave === "" ? [] : [`- wave_mode: ${o.wave ?? "off (source: profile)"}`]),
    ...(o.extra === undefined ? [] : [o.extra]),
    "## Queue",
    ...(o.queue ?? [`- [x] ${ITEM(1)}`]).map((q) => (q.startsWith("- [") ? q : `- [ ] ${q}`)),
    "## Current",
    "## Progress",
    "",
  ].join("\n");

let tmp: string;
let store: Store;
let workspace: string;
let ws: number;
const apis: ApiServer[] = [];
const cleanups: (() => void)[] = [];

function crew(id: string): void {
  store.prepare("INSERT OR REPLACE INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES (?, ?, 'crab', 'crew-teal', 'active', 'owner', '{}')").run(id, id);
  const file = agentSettingsPath(store.dataDir, id);
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, JSON.stringify({ model: "claude-sonnet-4-5", permission_mode: "default", tool_policy: { allowedTools: ["Read"], allowedBashPrefixes: [] }, connectors: [], workspaces: [] }));
}

function writeRun(text: string): string {
  const path = join(workspace, ".supervisor", "automate", `${RUN}.md`);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, text);
  return path;
}

function link(agent = "lwm", session = COORD): void {
  store.prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, ?, 'x', ?)").run(workspace, RUN, session, agent, T0.toISOString());
}

/** The pinned 18.3.0 cockpit with Loomwright's `automate-queue-add` declared beside it (or not). */
function contract(withAdd = true, args: readonly string[] = QUEUE_ADD_ARGS): ResolvedCockpitContract {
  const base = resolveCockpitContract({ plugin_version: "18.3.0", commands: Object.keys(PINNED_COCKPIT_CONTRACTS["18.3.0"]!.commands).map((name) => ({ name })) });
  if (!withAdd) return base;
  return {
    ...base,
    actions: [
      ...base.actions,
      { name: QUEUE_ADD_ACTION, report: null, script: "scripts/automate-queue.sh", args: [...args], effect: "local-write", manual_only: true, never_from_host: false, needs_input: ["runfile", "items", "owner_command"], refuses: "…", source: "contract" },
    ],
  } as ResolvedCockpitContract;
}

interface Recorded {
  readonly script: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: NodeJS.ProcessEnv | undefined;
}

/** A `ScriptRun` that answers `answer` (JSON) and records each call. */
function recorder(answer: Partial<QueueAddAnswer> | string, code = 0): { run: ScriptRun; calls: Recorded[] } {
  const calls: Recorded[] = [];
  const run: ScriptRun = async (script, args, opts): Promise<ScriptResult> => {
    calls.push({ script, args, cwd: opts.cwd, env: opts.env });
    const stdout = typeof answer === "string" ? answer : JSON.stringify({ schema_version: 1, run_id: RUN, added: [], refused: [], limit: null, woke: null, ...answer });
    return { code, stdout, stderr: "" };
  };
  return { run, calls };
}

let install: string;
let coordinatorStatus: string;

function deps(o: { run?: ScriptRun; target?: Partial<CockpitTarget>; contract?: ResolvedCockpitContract; env?: (id: number) => NodeJS.ProcessEnv } = {}): CockpitActionDeps {
  return {
    store,
    now: () => T0,
    targetOf: (id) => (id === ws ? ({ workspace: { id: ws, path: workspace, repo: REPO }, installPath: install, contract: o.contract ?? contract(), ...o.target } satisfies CockpitTarget) : { error: "workspace_unknown", message: "no" }),
    sessions: {
      startSession: () => Promise.reject(new Error("a page start never starts a session itself")),
      getSession: (id: number) => (id === COORD ? ({ id, status: coordinatorStatus } as never) : undefined),
    },
    wrightSettings: () => ({ model: "claude-wright", permissionMode: "default" }),
    readRunState: (c) => readRunState(c),
    killSwitchEngaged: () => false,
    laneCommandEnv: o.env ?? ((id) => ({ COORDINATOR_ENV: String(id), LOOMWRIGHT_HOST_MODE: "1" })),
    ...(o.run === undefined ? {} : { queueAddRunner: o.run }),
  };
}

const start = (d: CockpitActionDeps, args: readonly string[] = ["--backlog", PLAN], o: { ownerJoin?: boolean; startedBy?: "owner" | "wright" } = {}) =>
  startCockpitAction(d, { workspaceId: ws, action: "automate", startedBy: o.startedBy ?? "owner", args, ownerJoin: o.ownerJoin ?? true });

async function settled(d: CockpitActionDeps, args?: readonly string[], o?: { ownerJoin?: boolean; startedBy?: "owner" | "wright" }) {
  const s = await start(d, args, o);
  if (!s.ok || s.run === null) throw new Error(`not started: ${JSON.stringify(s)}`);
  return s.done;
}

const events = (kind: string): Record<string, unknown>[] =>
  store
    .prepare<[string], string>("SELECT payload_json FROM events WHERE kind = ? ORDER BY id")
    .pluck()
    .all(kind)
    .map((p) => JSON.parse(p) as Record<string, unknown>);

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "d170-join-"));
  store = new Store({ dataDir: join(tmp, "data") });
  workspace = makeCheckout(tmp, "sandbox", `https://github.com/${REPO}.git`);
  install = join(tmp, "lw");
  mkdirSync(join(install, "scripts"), { recursive: true });
  writeFileSync(join(install, "scripts", "automate-queue.sh"), "#!/bin/bash\n");
  mkdirSync(join(workspace, ".supervisor", "requirements", "p"), { recursive: true });
  writeFileSync(join(workspace, PLAN), `# p: a plan doc\n\n## Status: pending\n\n## Checklist\n- [x] ${ITEM(1)}\n- [ ] ${ITEM(2)}\n- [ ] ${ITEM(3)}\n`);
  ws = Number(store.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, ?, ?, ?)").run(workspace, REPO, T0.toISOString(), T0.toISOString()).lastInsertRowid);
  crew("lwm");
  crew("other");
  setProjectManager(store, ws, "lwm", T0);
  store.prepare("INSERT INTO loomwright_action_modes (workspace_id, action, mode, set_at, set_by) VALUES (?, 'automate', 'auto', ?, 'owner')").run(ws, T0.toISOString());
  coordinatorStatus = "completed";
});

afterEach(async () => {
  for (const a of apis.splice(0)) await a.close();
  for (const c of cleanups.splice(0)) c();
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe("the queue add has no card of its own: only the page Start runs it", () => {
  it("the Actions area lists no automate-queue-add, though the contract declares it", () => {
    const d = deps();
    const target = d.targetOf(ws);
    if ("error" in target) throw new Error("no target");
    expect(target.contract.actions.some((a) => a.name === QUEUE_ADD_ACTION)).toBe(true);
    const names = cockpitCatalogueOf(d, target, []).map((e) => e.name);
    expect(names).not.toContain(QUEUE_ADD_ACTION);
    expect(names).toContain("automate");
  });

  it("a start of it by name is refused for every starter, and the script never runs", async () => {
    const { run, calls } = recorder({ added: [{ item: ITEM(2), fill: "queued", reason: "" }] });
    const d = deps({ run });
    for (const startedBy of ["owner", "wright"] as const) {
      const s = await startCockpitAction(d, { workspaceId: ws, action: QUEUE_ADD_ACTION, startedBy, input: { runfile: "x.md", items: ITEM(2), owner_command: "/loomwright:automate" } });
      expect(s).toMatchObject({ ok: false, error: "action_start_driven" });
    }
    expect(calls).toHaveLength(0);
    expect(store.prepare("SELECT count(*) FROM loomwright_action_runs").pluck().get()).toBe(0);
  });

  it("the page Start still finds the action and adds through it", async () => {
    writeRun(runFileText());
    link();
    const { run, calls } = recorder({ added: [{ item: ITEM(2), fill: "queued", reason: "" }, { item: ITEM(3), fill: "queued", reason: "" }] });
    const row = await settled(deps({ run }));
    expect(row.outcome).toMatch(/^added: Added 2 items to the running run/);
    expect(calls).toHaveLength(1);
  });
});

describe("the rule, pure (joinPlanOf)", () => {
  const live = (o: Parameters<typeof runFileText>[0] = {}, linked: JoinInput["run"] extends infer R ? (R extends { linked?: infer L } ? L : never) : never = { agent: "lwm", coordinator_session: COORD, playbook: null }) => ({
    run_id: RUN,
    text: runFileText(o),
    ...(linked === undefined ? {} : { linked }),
  });
  const input = (o: Partial<JoinInput> = {}): JoinInput => ({
    ownerStart: true,
    state: "live",
    run: live(),
    action: { args_template: QUEUE_ADD_ARGS, script: "scripts/automate-queue.sh" },
    manager: "lwm",
    flags: {},
    items: [ITEM(2), ITEM(3)],
    ...o,
  });
  const why = (o: Partial<JoinInput>): string => {
    const p = joinPlanOf(input(o));
    if (p.kind !== "fallback") throw new Error(`expected a fallback, got ${p.kind}`);
    return p.reason;
  };

  it("reads the live run's Run Config as Loomwright writes it", () => {
    expect(runConfigOf(runFileText())).toEqual({ mode: "safe", mode_source: "default", trust_source: "default", limit: 43, parallel: 5, wave_mode: "off", max_tokens: null });
    expect(runConfigOf(runFileText({ extra: "- max_tokens: 900" })).max_tokens).toBe(900);
    expect(queueItemsOf(runFileText({ queue: [`- [x] ${ITEM(1)}`, `- [ ] ${ITEM(2)}  # skipped: x`] }))).toEqual(new Set([ITEM(1), ITEM(2)]));
  });

  it("joins a per-PR parallel run Studio started as this project's Manager, with every item still to do", () => {
    expect(joinPlanOf(input())).toEqual({ kind: "join", run_id: RUN, items: [ITEM(2), ITEM(3)], skipped: [], coordinator_session: COORD });
    // A flag the owner set that equals the run's own is no difference; an unset one never is.
    expect(joinPlanOf(input({ flags: { parallel: 5, limit: 43 } })).kind).toBe("join");
    // An item already a row of the run's Queue is skipped and named, not sent (Loomwright would refuse the whole add).
    expect(joinPlanOf(input({ run: live({ queue: [`- [x] ${ITEM(1)}`, ITEM(2)] }) }))).toMatchObject({ kind: "join", items: [ITEM(3)], skipped: [ITEM(2)] });
  });

  it("nothing live, or a start that is not the owner's own request: queued exactly as before, with no reason", () => {
    expect(joinPlanOf(input({ state: "idle" }))).toEqual({ kind: "none" });
    expect(joinPlanOf(input({ state: "parked" }))).toEqual({ kind: "none" });
    expect(joinPlanOf(input({ ownerStart: false }))).toEqual({ kind: "none" });
  });

  it("every other case falls back to the queue with the reason in the owner's words", () => {
    expect(why({ run: undefined })).toMatch(/no run file reads running/);
    expect(why({ action: undefined })).toMatch(/can't add items to a running run \(it declares no automate-queue-add\)/);
    expect(why({ action: { args_template: [...QUEUE_ADD_ARGS, "--lane", "<lane>"], script: "s" } })).toMatch(/input Studio doesn't fill yet \(lane\)/);
    expect(why({ run: live({ parallel: "1" }) })).toMatch(/doesn't run lanes in parallel/);
    expect(why({ run: live({ parallel: "" }) })).toMatch(/doesn't run lanes in parallel/);
    expect(why({ run: live({ wave: "on (source: profile)" }) })).toMatch(/builds waves/);
    expect(why({ run: live({ wave: "" }) })).toMatch(/builds waves/);
    expect(why({ run: { run_id: RUN, text: runFileText() } })).toMatch(/Studio didn't start the running run/);
    expect(why({ run: live({}, { agent: "other", coordinator_session: COORD, playbook: null }) })).toMatch(/is other's, not this project's Manager's/);
    expect(why({ run: live({}, { agent: "lwm", coordinator_session: COORD, playbook: "nightly" }) })).toMatch(/belongs to the playbook nightly/);
    expect(why({ run: live({ mode: "auto-merge (source: flag)" }) })).toMatch(/merge mode \(auto-merge\) was set for that run alone/);
    expect(why({ run: live({ trust: "true (source: flag)" }) })).toMatch(/trust setting was set for that run alone/);
    expect(why({ flags: { limit: 5 } })).toBe(`You set a limit of 5; the running run ${RUN} keeps its own (43), so it would ignore yours.`);
    expect(why({ flags: { parallel: 3 } })).toMatch(/a lane count of 3; .* keeps its own \(5\)/);
    expect(why({ flags: { max_tokens: 900 } })).toMatch(/a token ceiling of 900; .* keeps its own \(none\)/);
    expect(why({ run: live({ queue: [ITEM(2), ITEM(3)] }) })).toBe(`All 2 of this plan's open items are already in the running run ${RUN}.`);
    expect(why({ items: [] })).toBe("This plan has no items still to do.");
    // A merge mode from the repo's profile is what a page start gets too, so it joins.
    expect(joinPlanOf(input({ run: live({ mode: "auto-merge (source: profile)" }) })).kind).toBe("join");
  });
});

describe("the command and its answer, pure", () => {
  it("fills the contract's template: one --item per item in plan order, the run file and the owner's command", () => {
    expect(queueAddArgs(QUEUE_ADD_ARGS, { runfile: "/c/r.md", items: ["a.md", "b.md"], owner_command: "/loomwright:automate --backlog p.md" })).toEqual([
      "add", "/c/r.md", "--item", "a.md", "--item", "b.md", "--by", "owner", "--owner-command", "/loomwright:automate --backlog p.md", "--json",
    ]);
    expect(queueAddArgs(["add", "<runfile>", "<items>"], { runfile: "r", items: ["a", "b"], owner_command: "c" })).toEqual(["add", "r", "a", "b"]);
    expect(queueAddArgs(["add", "<lane>"], { runfile: "r", items: [], owner_command: "c" })).toBeUndefined();
    expect(ownerCommandOf(["--backlog", PLAN, "--limit", "3"])).toBe(`/loomwright:automate --backlog ${PLAN} --limit 3`);
  });

  it("says what was added, and how many won't start in this run past its limit", () => {
    const answer = parseQueueAddJson(
      JSON.stringify({ schema_version: 1, run_id: RUN, added: [{ item: ITEM(2), fill: "start", reason: "can start at the next fill" }, { item: ITEM(3), fill: "wait", reason: "waits on x" }, { item: ITEM(4), fill: "start", reason: "r" }], refused: [], limit: { value: 2, processed: 0, unchecked_after: 4, past_limit: 2 }, woke: null }),
    ) as QueueAddAnswer;
    expect(addedWords(answer)).toBe(`Added 3 items to the running run ${RUN}; they start as lanes free up. 2 won't start in this run unless its limit (2) is raised.`);
    expect(addedWords({ ...answer, added: answer.added.slice(0, 1), limit: null }, [ITEM(5)])).toBe(`Added 1 item to the running run ${RUN}; it starts as lanes free up. 1 item was already in that run: ${ITEM(5)}.`);
    expect(parseQueueAddJson("not json")).toBeUndefined();
    expect(parseQueueAddJson(JSON.stringify({ schema_version: 2, added: [], refused: [] }))).toBeUndefined();
  });

  it("turns each of Loomwright's refusal codes into the fallback's reason", () => {
    const refused = (code: string, item = "run", words = "w"): string => refusalWords({ run_id: RUN, added: [], refused: [{ item, code, words }], limit: null, woke: null });
    expect(refused("run_not_live")).toBe("Couldn't add to the running run: the running run no longer takes items (it is held or no longer running) (Loomwright: w).");
    expect(refused("not_parallel")).toMatch(/doesn't run lanes in parallel/);
    expect(refused("wave_run")).toMatch(/builds waves/);
    expect(refused("run_busy")).toMatch(/stayed busy for a minute, so nothing was added/);
    expect(refused("plan_breaks")).toMatch(/would break the running run's plan/);
    expect(refused("something_new")).toMatch(/^Couldn't add to the running run: Loomwright refused the add \(Loomwright: w\)\.$/);
    expect(refused("no_touches", ITEM(2))).toBe(`Couldn't add to the running run, which takes all of a plan's items or none: ${ITEM(2)} has no ## Touches, so it would hold every lane.`);
    expect(refused("in_other_run", ITEM(3))).toMatch(/is queued in another unfinished run/);
    expect(queueAddedResumed("auto-resume: queue_added — resumed the coordinator (pid 4242) — the owner added items to the Queue")).toBe(true);
    expect(queueAddedResumed("auto-resume: held — another driver is live (run_lock_held 1); its lane-wait reports the added items")).toBe(false);
    expect(queueAddedResumed(null)).toBe(false);
  });
});

describe("the owner's page start joins the live run (startCockpitAction)", () => {
  it("adds the plan's open items through Loomwright's command, queues no second run, and says so", async () => {
    const runfile = writeRun(runFileText());
    link();
    const r = recorder({ added: [{ item: ITEM(2), fill: "start", reason: "can start at the next fill" }, { item: ITEM(3), fill: "start", reason: "can start at the next fill" }], limit: { value: 43, processed: 1, unchecked_after: 2, past_limit: 0 }, woke: "auto-resume: held — another driver is live (run_lock_held x); its lane-wait reports the added items" });
    const row = await settled(deps({ run: r.run }));
    expect(row).toMatchObject({ status: "done", outcome: `added: Added 2 items to the running run ${RUN}; they start as lanes free up.` });
    expect(queuedRuns(store)).toEqual([]);
    expect(r.calls).toEqual([
      {
        script: join(install, "scripts", "automate-queue.sh"),
        args: ["add", runfile, "--item", ITEM(2), "--item", ITEM(3), "--by", "owner", "--owner-command", `/loomwright:automate --backlog ${PLAN}`, "--json"],
        cwd: workspace,
        // The coordinator's lane command env, with the kernel as Loomwright's host launcher: its fire never spawns a session.
        env: { COORDINATOR_ENV: String(COORD), LOOMWRIGHT_HOST_MODE: "1", LOOMWRIGHT_AUTO_RESUME_LAUNCHER: HOST_LAUNCHER },
      },
    ]);
    expect(events(RUN_JOIN_EVENT)).toEqual([expect.objectContaining({ joined: true, run_id: RUN, items: [ITEM(2), ITEM(3)], wake: "loomwright_held" })]);
    // Loomwright held its fire (a live driver's lane-wait reports the add): the kernel wakes nothing.
    expect(events(COORDINATOR_WAKE_EVENT)).toEqual([]);
  });

  it("an Ask card the owner approves joins too: the owner's start is carried on the run's envelope", async () => {
    writeRun(runFileText());
    link();
    store.prepare("UPDATE loomwright_action_modes SET mode = 'ask' WHERE workspace_id = ?").run(ws);
    const r = recorder({ added: [{ item: ITEM(2), fill: "start", reason: "r" }, { item: ITEM(3), fill: "wait", reason: "r" }] });
    const d = deps({ run: r.run });
    const asked = await start(d);
    if (!asked.ok || asked.run === null) throw new Error("card");
    expect(asked.run.status).toBe("awaiting_approval");
    expect(r.calls).toEqual([]);
    decideApproval(store, { id: asked.run.approval_id as number, decision: "once", by: "owner" }, T0);
    const settledRun = await settleCockpitApproval(d, asked.run.id);
    expect(await settledRun?.done).toMatchObject({ status: "done", outcome: expect.stringMatching(/^added: Added 2 items/) });
    expect(r.calls).toHaveLength(1);
  });

  it("D171: the owner's Ask card says what happens in plain words, and its decision reads owner_join from the run row", async () => {
    // Pin: a settle that read the join flag from the card (or dropped it) would join after the envelope lost it below.
    writeRun(runFileText());
    link();
    store.prepare("UPDATE loomwright_action_modes SET mode = 'ask' WHERE workspace_id = ?").run(ws);
    const r = recorder({ added: [{ item: ITEM(2), fill: "start", reason: "r" }, { item: ITEM(3), fill: "wait", reason: "r" }] });
    const d = deps({ run: r.run });
    const asked = await start(d);
    if (!asked.ok || asked.run === null) throw new Error("card");
    const card = approvalView(store, getApproval(store, asked.run.approval_id as number)!);
    expect(card).toMatchObject({ started_by: "owner", payload: { cwd: workspace } });
    expect((card.payload as { summary: string }).summary).toBe("Start a run of p: a plan doc (2 items) in sandbox. If a run is already going here, the items join it when it can take them, or wait their turn behind it. It may push branches and open PRs; it never merges.");
    // The card carries no join flag of its own: the run row's envelope is the one place it lives.
    expect(card.payload).not.toHaveProperty("owner_join");
    expect(JSON.parse(getCockpitRun(store, asked.run.id)!.args as string)).toMatchObject({ owner_join: true });
    // A Wright start never joins (D170), so its card does not say it might.
    const wright = await start(d, undefined, { startedBy: "wright" });
    if (!wright.ok || wright.run === null) throw new Error("wright card");
    const wrightCard = approvalView(store, getApproval(store, wright.run.approval_id as number)!);
    expect(wrightCard.started_by).toBe("wright");
    expect((wrightCard.payload as { summary: string }).summary).toBe("Start a run of p: a plan doc (2 items) in sandbox. It may push branches and open PRs; it never merges.");
    // The owner's card approved after its run row lost owner_join queues instead of joining: the decision reads the row.
    store.prepare("UPDATE loomwright_action_runs SET args = json_remove(args, '$.owner_join') WHERE id = ?").run(asked.run.id);
    decideApproval(store, { id: asked.run.approval_id as number, decision: "once", by: "owner" }, T0);
    const settledRun = await settleCockpitApproval(d, asked.run.id);
    expect(await settledRun?.done).toMatchObject({ status: "done", outcome: expect.stringMatching(/^queued: run queue \d+/) });
    expect(r.calls).toEqual([]);
  });

  it("Loomwright's refusal falls back to the queue with its reason; nothing is retried", async () => {
    writeRun(runFileText());
    link();
    for (const [code, words] of [["run_busy", "the run is busy (run_lock_held) — nothing was added; try again in a moment"], ["no_touches", "its ## Touches reads 'absent'"]] as const) {
      const r = recorder({ refused: [{ item: code === "run_busy" ? "run" : ITEM(2), code, words }] }, 3);
      const row = await settled(deps({ run: r.run }));
      expect(row.status).toBe("done");
      expect(row.outcome).toMatch(code === "run_busy" ? /^queued: run queue \d+, lwm's run — Couldn't add to the running run: the running run stayed busy/ : /^queued: run queue \d+, lwm's run — Couldn't add to the running run, which takes all of a plan's items or none: .*has no ## Touches/);
      expect(r.calls).toHaveLength(1);
    }
    expect(queuedRuns(store)).toHaveLength(2);
    expect(events(RUN_JOIN_EVENT).map((e) => e.joined)).toEqual([false, false]);
  });

  it("an answer it can't read, or no lane command env, falls back with the reason", async () => {
    writeRun(runFileText());
    link();
    const garbled = await settled(deps({ run: recorder("automate-queue: usage: …", 2).run }));
    expect(garbled.outcome).toMatch(/— Loomwright's add gave no answer Studio can read \(automate-queue: usage: …\)/);
    const noEnv = await settled(deps({ run: recorder({}).run, env: () => { throw new Error("no coordinator"); } }));
    expect(noEnv.outcome).toMatch(/— Studio couldn't build the running run's command env \(no coordinator\)/);
  });

  it("a setting the live run would ignore, or a run that takes no adds: queued with the reason, and Loomwright is never asked", async () => {
    link();
    const r = recorder({});
    writeRun(runFileText());
    expect((await settled(deps({ run: r.run }), ["--backlog", PLAN, "--limit", "5"])).outcome).toMatch(/^queued: run queue \d+, lwm's run — You set a limit of 5; the running run .* keeps its own \(43\)/);
    writeRun(runFileText({ wave: "on (source: profile)" }));
    expect((await settled(deps({ run: r.run }))).outcome).toMatch(/— The running run .* builds waves/);
    writeRun(runFileText());
    expect((await settled(deps({ run: r.run, contract: contract(false) }))).outcome).toMatch(/declares no automate-queue-add/);
    expect(r.calls).toEqual([]);
  });

  it("never for a start that is not the owner's own request: Wright's, or one the route didn't mark", async () => {
    writeRun(runFileText());
    link();
    const r = recorder({ added: [{ item: ITEM(2), fill: "start", reason: "r" }] });
    expect((await settled(deps({ run: r.run }), undefined, { ownerJoin: false })).outcome).toMatch(/^queued: run queue \d+, lwm's run$/);
    // Wright starts through its own tool; even marked, a non-owner start never joins.
    store.prepare("UPDATE loomwright_action_modes SET mode = 'auto' WHERE workspace_id = ?").run(ws);
    expect((await settled(deps({ run: r.run }), undefined, { startedBy: "wright" })).outcome).toMatch(/^queued: run queue \d+, lwm's run$/);
    expect(r.calls).toEqual([]);
  });

  it("Loomwright's fire resumed the coordinator under its claim: the kernel is its host launcher, behind the wake blocks", async () => {
    writeRun(runFileText());
    link();
    coordinatorStatus = "running";
    const woke = "auto-resume: queue_added — resumed the coordinator (pid 4242) — the owner added items to the Queue";
    const r = recorder({ added: [{ item: ITEM(2), fill: "start", reason: "r" }], woke });
    const row = await settled(deps({ run: r.run }));
    expect(row.outcome).toMatch(/^added: Added 1 item/);
    // The coordinator is still live, so its own turn plans the rows: the unused claim is recorded, nothing is queued.
    expect(events(COORDINATOR_WAKE_UNLAUNCHED_EVENT)).toEqual([expect.objectContaining({ parent_run_id: RUN, why: "coordinator_live", lines: [woke] })]);
    expect(events(RUN_JOIN_EVENT)).toEqual([expect.objectContaining({ joined: true, wake: "blocked: coordinator_live" })]);
    expect(events(COORDINATOR_WAKE_EVENT)).toEqual([]);
  });
});

describe("the kernel as Loomwright's host launcher, with the run's real coordinator launch", () => {
  /** The run's coordinator: its kernel launch (a page run's, or a playbook's), ended `completed`, linked to the run. */
  function coordinator(playbook: number | null): void {
    const launch = { kind: "backlog", repo: REPO, backlog: join(workspace, PLAN), checkout: workspace, workspace_id: ws, playbook, playbook_version: playbook === null ? null : 1, task: null, source_session: null, started_by: "owner" };
    const q = enqueueEvent(store, { kind: "message", payload: { agent: "lwm", [AUTOMATE_RUN_KEY]: launch } }, T0).id;
    store.prepare("UPDATE event_queue SET status = 'done' WHERE id = ?").run(q);
    store.prepare("INSERT INTO sessions (id, agent, status, cwd, ended_at) VALUES (?, 'lwm', 'completed', ?, ?)").run(COORD, workspace, T0.toISOString());
    store.prepare("INSERT INTO work_steps (key, status, result_json) VALUES (?, 'done', ?)").run(`event:${q}:automate-run`, JSON.stringify({ session_id: COORD }));
    link();
  }

  it("Loomwright resumed the ended coordinator under its claim: the kernel queues that one resume (wake owner queue_add)", async () => {
    writeRun(runFileText());
    coordinator(null);
    const woke = "auto-resume: queue_added — resumed the coordinator (pid 4242) — the owner added items to the Queue";
    const row = await settled(deps({ run: recorder({ added: [{ item: ITEM(2), fill: "start", reason: "r" }], woke }).run }));
    expect(row.outcome).toMatch(/^added: Added 1 item/);
    const wakes = events(COORDINATOR_WAKE_EVENT);
    expect(wakes).toEqual([expect.objectContaining({ owner: "queue_add", by: "queue_add", transition: `queue-add ${row.id}`, via: "loomwright_auto_resume", lines: [woke] })]);
    expect(events(RUN_JOIN_EVENT)).toEqual([expect.objectContaining({ joined: true, wake: `woke: queue ${String(wakes[0]?.queue_id)}` })]);
    // That resume is the run's own coordinator's, never a second run: the page start queued none.
    expect(queuedRuns(store).filter((r) => r.kind === "backlog")).toEqual([]);
  });

  it("a run a playbook started (its launch names the playbook by id) runs on that playbook's settings: queued with the reason", async () => {
    writeRun(runFileText());
    coordinator(5);
    const r = recorder({});
    expect((await settled(deps({ run: r.run }))).outcome).toMatch(/— The running run .* belongs to the playbook 5/);
    expect(r.calls).toEqual([]);
  });
});

describe("owner only: the API server refuses a session's page start before routing (D55/D157's pattern)", () => {
  it("403 session_refused to a kernel-started session; the owner's own request from the app joins", async () => {
    writeRun(runFileText());
    link();
    const r = recorder({ added: [{ item: ITEM(2), fill: "start", reason: "r" }, { item: ITEM(3), fill: "start", reason: "r" }] });
    cleanups.push(
      registerLoomwrightCockpit(store, {
        now: () => T0,
        sessions: { startSession: async () => Promise.reject(new Error("no session in this test")), getSession: () => undefined },
        wrightSettings: () => undefined,
        baseEnv: {},
        resolveInstall: () => ({ installPath: install, contract: { plugin_version: "18.3.0", commands: Object.keys(PINNED_COCKPIT_CONTRACTS["18.3.0"]!.commands).map((name) => ({ name })), cockpit: { reports: null, actions: [{ name: QUEUE_ADD_ACTION, report: null, script: "scripts/automate-queue.sh", args: [...QUEUE_ADD_ARGS], effect: "local-write", manual_only: true, never_from_host: false, needs_input: ["runfile", "items", "owner_command"], refuses: "…" }], setup: null, signals: null, command_effects_declared: false, dropped: [] } } as never }),
        reportRunner: async () => "{}",
        setupRunner: async () => "",
        gh: async () => "{}",
        killSwitchEngaged: () => false,
        lanes: { laneCommandEnv: () => ({}), stopSession: async () => undefined },
        queueAddRunner: r.run,
      }),
    );
    const api = await startApiServer({
      store,
      sessions: { stopAll: async () => [], abandonSession: () => "abandoned" },
      loop: { start: () => {}, stop: async () => {} },
      authProviders: [],
      token: TOKEN,
      routes: mergeContributions(SHIPPED_CONTRIBUTIONS, PHASE1_RESERVED).routes,
    });
    apis.push(api);
    const call = (headers: Record<string, string> = {}) =>
      fetch(`http://127.0.0.1:${api.port}/loomwright/workspaces/${ws}/actions/automate/start`, {
        method: "POST",
        headers: { Authorization: `Bearer ${TOKEN}`, "Content-Type": "application/json", ...headers },
        body: JSON.stringify({ args: ["--backlog", PLAN] }),
      });
    const refused = await call({ [SESSION_MARKER_HEADER]: "9" });
    expect(refused.status).toBe(403);
    expect(((await refused.json()) as { error: string }).error).toBe("session_refused");
    expect(r.calls).toEqual([]);
    expect(queuedRuns(store)).toEqual([]);
    const owner = await call();
    expect(owner.status).toBe(200);
    const body = (await owner.json()) as { run: { id: number } };
    for (let i = 0; i < 50 && getCockpitRun(store, body.run.id)?.status === "running"; i++) await new Promise((done) => setTimeout(done, 10));
    expect(getCockpitRun(store, body.run.id)).toMatchObject({ status: "done", outcome: `added: Added 2 items to the running run ${RUN}; they start as lanes free up.` });
    expect(r.calls).toHaveLength(1);
    expect(isPageRunStart("POST", `/loomwright/workspaces/${ws}/actions/automate/start`)).toBe(true);
    expect(isPageRunStart("POST", `/loomwright/workspaces/${ws}/actions/janitor-act/start`)).toBe(false);
    expect(isPageRunStart("GET", `/loomwright/workspaces/${ws}/actions/automate/start`)).toBe(false);
    // No kernel tool adds to a run.
    for (const tool of mergeContributions(SHIPPED_CONTRIBUTIONS, PHASE1_RESERVED).tools) expect(tool.name, tool.name).not.toMatch(/queue_add|queue-add/);
  });
});

/** The newest install on this machine whose contract declares `automate-queue-add`, or `undefined` (CI). */
function realInstall(): string | undefined {
  const root = join(homedir(), ".claude", "plugins", "cache", "atelier", "loomwright");
  if (!existsSync(root)) return undefined;
  const versions = readdirSync(root)
    .filter((v) => /^\d+\.\d+\.\d+$/.test(v))
    .sort((a, b) => {
      const [x, y] = [a.split(".").map(Number), b.split(".").map(Number)];
      return (x[0]! - y[0]!) || (x[1]! - y[1]!) || (x[2]! - y[2]!);
    })
    .reverse();
  for (const v of versions) {
    const path = join(root, v);
    try {
      const caps = JSON.parse(readFileSync(join(path, "capabilities.json"), "utf8")) as { actions?: { name?: string }[] };
      if (caps.actions?.some((a) => a.name === QUEUE_ADD_ACTION) === true && existsSync(join(path, "scripts", "automate-queue.sh"))) return path;
    } catch {
      // not an install
    }
  }
  return undefined;
}

const REAL = realInstall();

describe.skipIf(REAL === undefined)("against the REAL installed automate-queue.sh", () => {
  const item = (n: number, touches = `src/0${n}.ts`) => writeFileSync(join(workspace, ITEM(n)), `# Item ${n}\n\n## Status: pending\n\n## Touches\n${touches}\n\n## Depends on\nnone\n`);

  /** The real install's contract, resolved as the kernel resolves it. */
  const realContract = (): ResolvedCockpitContract => resolveCockpitContract(readLoomwrightContract(REAL as string) as never);

  beforeEach(() => {
    execFileSync("git", ["init", "-q", workspace]);
    for (const n of [1, 2, 3]) item(n);
  });

  it("declares the args and inputs this build fills (the contract this test pins)", () => {
    const declared = realContract().actions.find((a) => a.name === QUEUE_ADD_ACTION);
    expect(declared).toMatchObject({ script: "scripts/automate-queue.sh", args: [...QUEUE_ADD_ARGS], needs_input: ["runfile", "items", "owner_command"], manual_only: true });
  });

  it("the kernel's own command adds the rows, writes ONE queue-add Progress line and its answer reads as the owner's words", async () => {
    const runfile = writeRun(runFileText({ limit: 2 }));
    link();
    // The seams stand in for lane-status and the resumer only; every check, the dry fill and the write are Loomwright's.
    const status = join(tmp, "status.json");
    writeFileSync(status, JSON.stringify({ lanes: [] }));
    const resumer = join(tmp, "auto-resume.sh");
    writeFileSync(resumer, "#!/bin/bash\necho \"auto-resume: held — another driver is live (run_lock_held test); its lane-wait reports the added items\"\n", { mode: 0o755 });
    const env = (): NodeJS.ProcessEnv => ({ ...process.env, LOOMWRIGHT_QUEUE_STATUS_JSON: status, LOOMWRIGHT_QUEUE_AUTO_RESUME: resumer, LOOMWRIGHT_QUEUE_NOW: "2026-12-21T10:00:00Z", LOOMWRIGHT_QUEUE_LOCK_WAIT_S: "2" });
    const row = await settled(deps({ run: runScript, target: { installPath: REAL as string }, contract: realContract(), env }));
    expect(row).toMatchObject({ status: "done", outcome: `added: Added 2 items to the running run ${RUN}; they start as lanes free up. 1 won't start in this run unless its limit (2) is raised.` });
    const after = readFileSync(runfile, "utf8");
    expect(after).toContain(`- [ ] ${ITEM(2)}\n- [ ] ${ITEM(3)}\n## Current`);
    expect(after.split("\n").filter((l) => l.includes(" queue-add: "))).toEqual([
      `- 2026-12-21T10:00:00Z queue-add: added 2 item(s) by owner — ${ITEM(2)}, ${ITEM(3)}; Queue now 3 rows (2 to do); limit 2, processed 1; 1 item(s) are past limit 2 and will not start in this run unless the limit is raised`,
    ]);
    expect(queuedRuns(store)).toEqual([]);
  });

  it("a real refusal leaves the run file byte-unchanged and the start queued with Loomwright's reason", async () => {
    item(3, "");
    const runfile = writeRun(runFileText());
    const before = readFileSync(runfile, "utf8");
    link();
    const env = (): NodeJS.ProcessEnv => ({ ...process.env, LOOMWRIGHT_QUEUE_STATUS_JSON: join(tmp, "none.json"), LOOMWRIGHT_QUEUE_AUTO_RESUME: "/usr/bin/false", LOOMWRIGHT_QUEUE_LOCK_WAIT_S: "2" });
    const row = await settled(deps({ run: runScript, target: { installPath: REAL as string }, contract: realContract(), env }));
    expect(row.outcome).toMatch(new RegExp(`^queued: run queue \\d+, lwm's run — Couldn't add to the running run, which takes all of a plan's items or none: ${ITEM(3).replace(/[.]/g, "\\.")} has no ## Touches`));
    expect(readFileSync(runfile, "utf8")).toBe(before);
    expect(queuedRuns(store)).toHaveLength(1);
  });
});
