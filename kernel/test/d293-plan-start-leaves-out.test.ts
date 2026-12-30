// D293: a start from a plan leaves out the items another unfinished run holds, that wait in a queued run, or that are
// done; it starts the rest and says which it left out and where they are. Driven through the real `startCockpitAction`
// with a recording `ScriptRun`, and the real `EventLoop` for a queued run's turn. Fixtures only: no Loomwright install.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agentSettingsPath } from "../src/agents/index.js";
import { decideApproval, getApproval } from "../src/approvals/store.js";
import { handleAutomateRun } from "../src/automate/launch.js";
import { settlePageStarts } from "../src/automate/page-start-outcome.js";
import { PICKED_DIR } from "../src/automate/picked-list.js";
import { queuedRuns } from "../src/automate/run-queue.js";
import { readRunState } from "../src/automate/run-state.js";
import { getCockpitRun, settleCockpitApproval, startCockpitAction } from "../src/loomwright/actions.js";
import type { CockpitActionDeps, CockpitTarget } from "../src/loomwright/actions.js";
import { PINNED_COCKPIT_CONTRACTS, resolveCockpitContract } from "../src/loomwright/cockpit-contract.js";
import type { ResolvedCockpitContract } from "../src/loomwright/cockpit-contract.js";
import type { ScriptRun } from "../src/loomwright/lanes.js";
import { leftOutWords } from "../src/loomwright/picked-items.js";
import type { LeftOut } from "../src/loomwright/picked-items.js";
import { setProjectManager } from "../src/loomwright/project-crew.js";
import { QUEUE_ADD_ACTION } from "../src/loomwright/run-join.js";
import { EventLoop } from "../src/loop/index.js";
import type { EventSessions } from "../src/loop/types.js";
import { AdmissionRefusedError } from "../src/sessions/index.js";
import type { SessionHandle, StartSessionParams } from "../src/sessions/index.js";
import { Store } from "../src/store/index.js";
import { makeCheckout } from "./fixtures/loomwright-run-files/harness.js";

const T0 = new Date("2026-12-24T10:00:00.000Z");
const REPO = "o/r";
const RUN = "automate-2026-12-24-090000";
const COORD = 902;
const ITEM = (n: number): string => `.supervisor/requirements/p/0${n}-item.md`;

let tmp: string;
let store: Store;
let workspace: string;
let ws: number;
let clock: Date;

const item = (n: number, status = "pending"): void => writeFileSync(join(workspace, ITEM(n)), `# Item ${n}\n\n## Status: ${status}\n\n## Touches\n- a.ts\n\n## Depends on\nnone\n`);

function liveRun(queue: readonly string[], limit = 43, status = "running"): void {
  mkdirSync(join(workspace, ".supervisor", "automate"), { recursive: true });
  writeFileSync(
    join(workspace, ".supervisor", "automate", `${RUN}.md`),
    ["# Automate Run: a plan", `## Status: ${status}`, "## Source", "- backlog x", "## Run Config", `- mode: safe (source: default) | limit: ${limit} | trust_unprotected: false (source: default)`, "- parallel: 5", "- wave_mode: off (source: profile)", "## Queue", ...queue, "## Current", "## Progress", ""].join("\n"),
  );
  store.prepare("INSERT OR IGNORE INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, ?, 'lwm', 'x', ?)").run(workspace, RUN, COORD, T0.toISOString());
}

const contract = (): ResolvedCockpitContract => {
  const base = resolveCockpitContract({ plugin_version: "18.3.0", commands: Object.keys(PINNED_COCKPIT_CONTRACTS["18.3.0"]!.commands).map((name) => ({ name })) });
  const args = ["add", "<runfile>", "--item", "<items>", "--by", "owner", "--owner-command", "<owner_command>", "--json"];
  return { ...base, actions: [...base.actions, { name: QUEUE_ADD_ACTION, report: null, script: "scripts/automate-queue.sh", args, effect: "local-write", manual_only: true, never_from_host: false, needs_input: ["runfile", "items", "owner_command"], refuses: "…", source: "contract" }] } as ResolvedCockpitContract;
};

/** Loomwright's add: `answers` in turn, the last one again after that. */
function adds(...answers: readonly (Record<string, unknown> | "silence")[]): { run: ScriptRun; items: string[][] } {
  const items: string[][] = [];
  const run: ScriptRun = async (_script, args) => {
    items.push(args.filter((_a, i) => args[i - 1] === "--item"));
    const a = answers[Math.min(items.length, answers.length) - 1];
    return a === "silence" || a === undefined ? { code: null, stdout: "", stderr: "" } : { code: 0, stdout: JSON.stringify({ schema_version: 1, run_id: RUN, added: [], refused: [], limit: null, woke: null, ...a }), stderr: "" };
  };
  return { run, items };
}

const target = (): CockpitTarget => ({ workspace: { id: ws, path: workspace, repo: REPO }, installPath: join(tmp, "lw"), contract: contract() });
const deps = (run?: ScriptRun): CockpitActionDeps => ({
  store,
  now: () => clock,
  targetOf: (id) => (id === ws ? target() : { error: "workspace_unknown", message: "no" }),
  sessions: { startSession: () => Promise.reject(new Error("a page start never starts a session itself")), resumeSession: () => Promise.reject(new Error("never")), getSession: () => undefined },
  wrightSettings: () => ({ model: "claude-wright", permissionMode: "default" }),
  readRunState: (c) => readRunState(c),
  killSwitchEngaged: () => false,
  laneCommandEnv: () => ({}),
  ...(run === undefined ? {} : { queueAddRunner: run }),
});

const start = (d: CockpitActionDeps, items: unknown, o: { args?: readonly string[]; startedBy?: "owner" | "wright" } = {}) =>
  startCockpitAction(d, { workspaceId: ws, action: "automate", startedBy: o.startedBy ?? "owner", args: o.args ?? [], ownerJoin: true, items });
async function outcome(d: CockpitActionDeps, items: unknown, args?: readonly string[]) {
  const s = await start(d, items, args === undefined ? {} : { args });
  if (!s.ok) return `${s.error}: ${s.message}`;
  if (s.run === null) throw new Error("manual");
  return (await s.done).outcome;
}
const lists = (): string[] => (existsSync(join(workspace, PICKED_DIR)) ? readdirSync(join(workspace, PICKED_DIR)) : []);
const flagsOf = (queue: number): unknown => (JSON.parse(store.prepare<[number], string>("SELECT payload_json FROM event_queue WHERE id = ?").pluck().get(queue) as string) as { automate_run: { flags?: unknown } }).automate_run.flags;
const mode = (m: string): void => void store.prepare("INSERT OR REPLACE INTO loomwright_action_modes (workspace_id, action, mode, set_at, set_by) VALUES (?, 'automate', ?, ?, 'owner')").run(ws, m, T0.toISOString());

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "d194-"));
  clock = T0;
  store = new Store({ dataDir: join(tmp, "data") });
  workspace = makeCheckout(tmp, "sandbox", `https://github.com/${REPO}.git`);
  mkdirSync(join(tmp, "lw", "scripts"), { recursive: true });
  writeFileSync(join(tmp, "lw", "scripts", "automate-queue.sh"), "#!/bin/bash\n");
  mkdirSync(join(workspace, ".supervisor", "requirements", "p"), { recursive: true });
  for (const n of [1, 2, 3]) item(n);
  ws = Number(store.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, ?, ?, ?)").run(workspace, REPO, T0.toISOString(), T0.toISOString()).lastInsertRowid);
  store.prepare("INSERT OR REPLACE INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES ('lwm', 'lwm', 'crab', 'crew-teal', 'active', 'owner', '{}')").run();
  const file = agentSettingsPath(store.dataDir, "lwm");
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, JSON.stringify({ model: "claude-sonnet-4-5", permission_mode: "default", tool_policy: { allowedTools: ["Read"], allowedBashPrefixes: [] }, connectors: [], workspaces: [] }));
  setProjectManager(store, ws, "lwm", T0);
  mode("auto");
});
afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

const OTHER = "automate-2026-12-24-070000";
/** A second unfinished run, one Studio did not start. */
function writeOther(queue: readonly string[]): void {
  mkdirSync(join(workspace, ".supervisor", "automate"), { recursive: true });
  writeFileSync(join(workspace, ".supervisor", "automate", `${OTHER}.md`), ["# Automate Run: other", "## Status: paused", "- pause_reason: awaiting_merge", "## Run Config", "## Queue", ...queue, "## Current", "## Progress", ""].join("\n"));
}
const PLAN = ".supervisor/requirements/p/_BACKLOG-2026-12-24-080000-p.md";
const plan = (...ns: readonly number[]): void => writeFileSync(join(workspace, PLAN), `# The plan\n\n## Status: pending\n\n## Checklist\n${ns.map((n) => `- [ ] ${ITEM(n)}`).join("\n")}\n`);
const listed = (path: string): string[] => (readFileSync(path, "utf8").match(/^- \[ \] .+$/gm) ?? []).map((l) => l.slice(6));

const startPlan = (d: CockpitActionDeps, o: { args?: readonly string[]; by?: "owner" | "wright" } = {}) =>
  startCockpitAction(d, { workspaceId: ws, action: "automate", startedBy: o.by ?? "owner", args: ["--backlog", PLAN, ...(o.args ?? [])], ownerJoin: (o.by ?? "owner") === "owner" });
/** What the start came to: its outcome and what it says it left out. */
async function ran(d: CockpitActionDeps, o: Parameters<typeof startPlan>[1] = {}): Promise<{ outcome: string; left?: string }> {
  const s = await startPlan(d, o);
  if (!s.ok) return { outcome: `${s.error}: ${s.message}` };
  if (s.run === null) throw new Error("manual");
  return rowOf((await s.done).id);
}
function rowOf(id: number): { outcome: string; left?: string } {
  const row = getCockpitRun(store, id)!;
  const { left_out } = JSON.parse(row.args as string) as { left_out?: string };
  return { outcome: row.outcome as string, ...(left_out === undefined ? {} : { left: left_out }) };
}
const queuedItems = (): string[] => listed(queuedRuns(store)[0]!.backlog as string);

describe("a plan start checks where each item is", () => {
  it("takes the plan as it is when nothing holds an item", async () => {
    plan(1, 2, 3);
    expect(await ran(deps())).toEqual({ outcome: "queued: run queue 1, lwm's run" });
    expect(queuedRuns(store)[0]!.backlog).toBe(join(workspace, PLAN));
    expect(lists()).toEqual([]);
  });

  it("leaves out what a paused run holds, queues a run of the rest and says where the others are", async () => {
    plan(1, 2, 3);
    liveRun([`- [ ] ${ITEM(2)}`], 43, "paused");
    expect(await ran(deps())).toEqual({ outcome: "queued: run queue 1, lwm's run", left: `Left out 1 item. In the run ${RUN}: "Item 2".` });
    expect(queuedItems()).toEqual([ITEM(1), ITEM(3)]);
    expect(readFileSync(queuedRuns(store)[0]!.backlog as string, "utf8")).toContain(`A start from ${PLAN}, without the items that are done or in another run.`);
    // The owner's own limit was not set, so Loomwright's stays, as for any plan.
    expect(flagsOf(1)).toBeUndefined();
  });

  it("leaves out what a queued run will take, and what a run finished without a stamp", async () => {
    plan(1, 2, 3);
    liveRun([`- [x] ${ITEM(3)}`], 43, "done");
    await outcome(deps(), [ITEM(1)]);
    expect(await ran(deps())).toEqual({ outcome: "queued: run queue 2, lwm's run", left: 'Left out 2 items. Waiting in a queued run: "Item 1". Already done: "Item 3".' });
    expect(listed(queuedRuns(store)[1]!.backlog as string)).toEqual([ITEM(2)]);
  });

  it("an item stamped done is named, and the plan doc stays the run's: Loomwright skips a stamped item itself", async () => {
    plan(1, 2);
    item(1, "done (2026-12-24)");
    expect(await ran(deps())).toMatchObject({ left: 'Left out 1 item. Already done: "Item 1".' });
    expect(queuedRuns(store)[0]!.backlog).toBe(join(workspace, PLAN));
  });

  it("starts nothing when nothing is left, and says why", async () => {
    plan(1, 2);
    item(1, "done (2026-12-24)");
    liveRun([`- [ ] ${ITEM(2)}`], 43, "paused");
    expect(await ran(deps())).toEqual({ outcome: `items_not_ready: This plan has nothing left to start. In the run ${RUN}: "Item 2". Already done: "Item 1".` });
    expect(queuedRuns(store)).toEqual([]);
    expect(lists()).toEqual([]);
  });

  it("names at most three items of one place", () => {
    const at = (n: number): LeftOut => ({ path: ITEM(n), title: `Item ${n}`, place: { in: "done" } });
    expect(leftOutWords([1, 2, 3].map(at))).toBe('Left out 3 items. Already done: "Item 1", "Item 2" and "Item 3".');
    expect(leftOutWords([1, 2, 3, 4, 5].map(at))).toBe('Left out 5 items. Already done: "Item 1", "Item 2" and 3 more.');
  });

  it("one item left of a plan started with lanes runs alone", async () => {
    plan(1, 2);
    liveRun([`- [ ] ${ITEM(2)}`], 43, "paused");
    expect(await ran({ ...deps(), hasParallelResolve: () => true, parallelResolve: () => ({ kind: "count", value: 3, source: "profile" }) }, { args: ["--parallel", "3"] })).toMatchObject({ outcome: "queued: run queue 1, lwm's run" });
    expect(flagsOf(1)).toEqual({ parallel: 0 });
  });
});

describe("a run is going", () => {
  it("adds only what is free, so one held item no longer keeps the rest out", async () => {
    plan(1, 2, 3);
    liveRun([`- [ ] ${ITEM(1)}`]);
    writeOther([`- [ ] ${ITEM(2)}`]);
    const add = adds({ added: [{ item: ITEM(3), fill: "start", reason: "" }] });
    const done = await ran(deps(add.run));
    expect(add.items).toEqual([[ITEM(3)]]);
    expect(done.outcome).toBe(`added: Added 1 item to the running run ${RUN}; it starts as lanes free up. 1 item was already in that run: ${ITEM(1)}.`);
    expect(done.left).toBe(`Left out 1 item. In the run ${OTHER}: "Item 2".`);
  });

  it("still says so when the running run holds them all", async () => {
    plan(1, 2);
    liveRun([`- [ ] ${ITEM(1)}`, `- [ ] ${ITEM(2)}`]);
    expect((await ran(deps())).outcome).toMatch(/^already: All 2 of its open items are already in the running run/);
    expect(queuedRuns(store)).toEqual([]);
  });
});

describe("through an approval card", () => {
  beforeEach(() => mode("ask"));

  it.each(["owner", "wright"] as const)("the card of a start by %s says what is left out, and it is checked again on yes", async (by) => {
    plan(1, 2, 3);
    writeOther([`- [ ] ${ITEM(1)}`]);
    const s = await startPlan(deps(), { by });
    if (!s.ok || s.run === null) throw new Error("not a card");
    const card = getApproval(store, s.run.approval_id as number)!;
    expect((JSON.parse(card.payload_json) as { summary: string }).summary).toContain(`Start a run of The plan (2 items) in sandbox. Left out 1 item. In the run ${OTHER}: "Item 1".`);
    writeOther([`- [ ] ${ITEM(1)}`, `- [ ] ${ITEM(2)}`]);
    decideApproval(store, { id: card.id, decision: "once", by: "owner" }, T0);
    const settled = await settleCockpitApproval(deps(), s.run.id);
    expect(rowOf((await settled!.done).id)).toEqual({ outcome: "queued: run queue 1, lwm's run", left: `Left out 2 items. In the run ${OTHER}: "Item 1" and "Item 2".` });
    expect(queuedItems()).toEqual([ITEM(3)]);
  });

  it("no card is raised for a plan with nothing left", async () => {
    plan(1);
    writeOther([`- [ ] ${ITEM(1)}`]);
    expect(await startPlan(deps(), { by: "wright" })).toMatchObject({ ok: false, error: "items_not_ready", message: `This plan has nothing left to start. In the run ${OTHER}: "Item 1".` });
  });
});

describe("a queued run's turn", () => {
  const starts: StartSessionParams[] = [];
  const turn = async (refuse?: Error): Promise<void> => {
    const sessions: EventSessions = {
      startSession: async (p) => {
        if (refuse !== undefined) throw refuse;
        starts.push(p);
        store.prepare("INSERT INTO sessions (id, agent, status, cwd) VALUES (500, ?, 'running', ?)").run(p.agent, p.cwd ?? null);
        return { id: 500 } as unknown as SessionHandle;
      },
      resumeSession: () => Promise.reject(new Error("unexpected resume")),
      getSession: () => undefined,
    };
    store.prepare("UPDATE event_queue SET not_before = NULL WHERE status = 'pending'").run();
    await new EventLoop({ store, handlers: { message: handleAutomateRun }, sessions }).tick();
  };
  const notices = (): { title: string; body: string }[] => store.prepare<[], { title: string; body: string }>("SELECT title, body FROM notifications ORDER BY id").all();
  beforeEach(() => void starts.splice(0));

  it("leaves out what went elsewhere while it waited, tells the owner, and cuts the list once however often it is tried", async () => {
    plan(1, 2, 3);
    const id = ((await startPlan(deps())) as { run: { id: number } }).run.id;
    writeOther([`- [ ] ${ITEM(2)}`]);
    await turn(new AdmissionRefusedError("paused", new Date().toISOString(), "paused: later"));
    await turn();
    expect(starts).toHaveLength(1);
    expect(lists()).toHaveLength(1);
    const list = join(workspace, PICKED_DIR, lists()[0]!);
    expect(starts[0]!.prompt).toContain(`--backlog ${list}`);
    expect(listed(list)).toEqual([ITEM(1), ITEM(3)]);
    expect(rowOf(id).left).toBe(`Left out 1 item. In the run ${OTHER}: "Item 2".`);
    expect(notices()).toEqual([{ title: "Your queued run starts without some items", body: `They went somewhere else while the run waited. Left out 1 item. In the run ${OTHER}: "Item 2".` }]);
  });

  it("a list of ticked items is checked too, and its old list goes", async () => {
    await outcome(deps(), [ITEM(1), ITEM(2)]);
    const before = lists();
    writeOther([`- [ ] ${ITEM(2)}`]);
    await turn();
    expect(lists()).toHaveLength(1);
    expect(lists()).not.toEqual(before);
    expect(listed(join(workspace, PICKED_DIR, lists()[0]!))).toEqual([ITEM(1)]);
  });

  it("starts nothing when nothing is left, and the owner hears why", async () => {
    plan(1);
    const id = ((await startPlan(deps())) as { run: { id: number } }).run.id;
    writeOther([`- [ ] ${ITEM(1)}`]);
    await turn();
    expect(starts).toEqual([]);
    settlePageStarts(store, new Date());
    expect(rowOf(id).outcome).toBe(`start_failed: launch_refused: This plan has nothing left to start. In the run ${OTHER}: "Item 1".`);
    expect(notices()).toEqual([{ title: "The run you started did not start", body: `This plan has nothing left to start. In the run ${OTHER}: "Item 1". Nothing was queued or launched.\nThere is nothing for you to do.` }]);
  });
});
