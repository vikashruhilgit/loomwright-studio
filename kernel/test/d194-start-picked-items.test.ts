// D194: the owner ticks requirements and starts them: they join the live run, or a new run of exactly those items is
// queued. Driven through the real `startCockpitAction` and routes with a recording `ScriptRun`. Fixtures only: no
// Loomwright install, no session, no run.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agentSettingsPath } from "../src/agents/index.js";
import { decideApproval, getApproval } from "../src/approvals/store.js";
import { PICKED_DIR, removePickedList, writePickedList } from "../src/automate/picked-list.js";
import { dequeueRun, queuedRuns } from "../src/automate/run-queue.js";
import { readRunState } from "../src/automate/run-state.js";
import { joinRetriesDue, settleCockpitApproval, startCockpitAction, startOutlook } from "../src/loomwright/actions.js";
import type { CockpitActionDeps, CockpitTarget } from "../src/loomwright/actions.js";
import { PINNED_COCKPIT_CONTRACTS, resolveCockpitContract } from "../src/loomwright/cockpit-contract.js";
import type { ResolvedCockpitContract } from "../src/loomwright/cockpit-contract.js";
import type { ScriptRun } from "../src/loomwright/lanes.js";
import { pickedItems, waitingItems } from "../src/loomwright/picked-items.js";
import { setProjectManager } from "../src/loomwright/project-crew.js";
import { QUEUE_ADD_ACTION } from "../src/loomwright/run-join.js";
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

describe("nothing running: a run of exactly the ticked items", () => {
  it("writes one list, queues it, and lets the run work through all of them", async () => {
    expect(startOutlook(deps(), target())).toMatchObject({ how: "new", room: null });
    expect(await outcome(deps(), [ITEM(3), ITEM(1)])).toBe("queued: run queue 1, lwm's run");
    const [queued] = queuedRuns(store);
    const text = readFileSync(queued!.backlog as string, "utf8");
    // File order, whatever order the owner ticked them in; item 2 was not ticked.
    expect(text.match(/^- \[ \] .+$/gm)).toEqual([`- [ ] ${ITEM(1)}`, `- [ ] ${ITEM(3)}`]);
    expect(text).toContain("## Status: done (index document");
    expect(flagsOf(queued!.queue_id)).toEqual({ limit: 2 });
    expect(waitingItems(store, target().workspace)).toEqual([ITEM(1), ITEM(3)].map((path) => ({ path, queue_id: 1, title: expect.any(String) as string })));
  });

  it("the owner's own limit wins", async () => {
    await outcome(deps(), [ITEM(1), ITEM(2)], ["--limit", "1"]);
    expect(flagsOf(1)).toEqual({ limit: 1 });
  });

  it("an item that already waits in the queue is not started twice; taking the run out frees it and its list", async () => {
    await outcome(deps(), [ITEM(1)]);
    expect(await outcome(deps(), [ITEM(1), ITEM(2)])).toBe('items_not_ready: "Item 1" is already waiting to start in a queued run. Nothing started.');
    expect(lists()).toHaveLength(1);
    expect(dequeueRun(store, 1, T0)).toMatchObject({ ok: true });
    expect(lists()).toEqual([]);
    expect(await outcome(deps(), [ITEM(1), ITEM(2)])).toBe("queued: run queue 2, lwm's run");
  });

  it("asks first when Automate is set to Ask, names the items on the card, and writes nothing until the owner says yes", async () => {
    mode("ask");
    const s = await start(deps(), [ITEM(1), ITEM(2)]);
    if (!s.ok || s.run === null) throw new Error("not a card");
    const card = getApproval(store, s.run.approval_id as number)!;
    expect(JSON.parse(card.payload_json)).toMatchObject({ summary: "Start a run of 2 requirements you picked in sandbox. If a run is already going here, the items join it when it can take them, or wait their turn behind it. It may push branches and open PRs; it never merges.", items: [ITEM(1), ITEM(2)] });
    expect(lists()).toEqual([]);
    decideApproval(store, { id: card.id, decision: "once", by: "owner" }, T0);
    const settled = await settleCockpitApproval(deps(), s.run.id);
    expect((await settled!.done).outcome).toBe("queued: run queue 1, lwm's run");
  });
});

describe("a run is going", () => {
  it("adds the ticked items to it, with no list and no second run", async () => {
    liveRun([`- [x] ${ITEM(3)}`, "- [ ] .supervisor/requirements/p/09-other.md"]);
    expect(startOutlook(deps(), target())).toEqual({ how: "join", run_id: RUN, limit: 43, room: 41, why: null });
    const add = adds({ added: [{ item: ITEM(1), fill: "start", reason: "" }, { item: ITEM(2), fill: "start", reason: "" }] });
    expect(await outcome(deps(add.run), [ITEM(2), ITEM(1)])).toMatch(/^added: Added 2 items to the running run/);
    expect(add.items).toEqual([[ITEM(1), ITEM(2)]]);
    expect(queuedRuns(store)).toEqual([]);
    expect(lists()).toEqual([]);
  });

  it("an answer that never came waits in the queue with its list, and a later try that joins takes both away", async () => {
    liveRun(["- [ ] .supervisor/requirements/p/09-other.md"]);
    const add = adds("silence", { added: [{ item: ITEM(1), fill: "start", reason: "" }] });
    expect(await outcome(deps(add.run), [ITEM(1)])).toMatch(/^queued: run queue 1, .*tries again/);
    expect(lists()).toHaveLength(1);
    clock = new Date(T0.getTime() + 61_000);
    await Promise.all(joinRetriesDue(deps(add.run)));
    expect(add.items).toEqual([[ITEM(1)], [ITEM(1)]]);
    expect(queuedRuns(store)).toEqual([]);
    expect(lists()).toEqual([]);
  });

  it("says when the run is full, and why when it takes no items at all", () => {
    liveRun([`- [x] ${ITEM(3)}`, "- [ ] .supervisor/requirements/p/09-other.md"], 2);
    expect(startOutlook(deps(), target())).toMatchObject({ how: "join", limit: 2, room: 0 });
    store.prepare("UPDATE lane_runs SET agent = 'other'").run();
    expect(startOutlook(deps(), target())).toMatchObject({ how: "wait", run_id: RUN, why: expect.stringContaining("not this project's Manager's") as string });
  });
});

describe("what the kernel won't start, whatever the page showed", () => {
  it("a finished, parked, unknown or held item stops the whole start, in words, and nothing is written", async () => {
    item(1, "done (2026-12-24)");
    expect(await outcome(deps(), [ITEM(1), ITEM(2)])).toBe('items_not_ready: "Item 1" is already done. Nothing started.');
    item(1, "parked (waits)");
    expect(await outcome(deps(), [ITEM(1), ITEM(2), ".supervisor/requirements/p/gone.md"])).toBe('items_not_ready: "Item 1" is parked, and 1 more of these can\'t start either. Nothing started.');
    expect(await outcome(deps(), [".supervisor/requirements/p/_BACKLOG-x.md"])).toBe('items_not_ready: ".supervisor/requirements/p/_BACKLOG-x.md" is a plan, not one requirement. Nothing started.');
    liveRun([`- [ ] ${ITEM(2)}`], 43, "paused");
    expect(await outcome(deps(), [ITEM(2)])).toBe(`items_not_ready: "Item 2" is already in the run ${RUN}. Nothing started.`);
    expect(lists()).toEqual([]);
    expect(queuedRuns(store)).toEqual([]);
  });

  it("only the owner names items, only for a run, and only requirement files", async () => {
    expect(await start(deps(), [ITEM(1)], { startedBy: "wright" })).toMatchObject({ ok: false, error: "invalid_input" });
    expect(await startCockpitAction(deps(), { workspaceId: ws, action: "backlog", startedBy: "owner", items: [ITEM(1)] })).toMatchObject({ ok: false, error: "invalid_input" });
    for (const bad of [[], "x", [1], ["/etc/passwd"], [".supervisor/requirements/../x.md"], [".supervisor/requirements/a b.md"], [".supervisor/requirements/a.md\n- [ ] x"], Array.from({ length: 201 }, (_v, i) => ITEM(i))]) expect(typeof pickedItems(bad)).toBe("string");
    expect(pickedItems([ITEM(2), ITEM(1), ITEM(2)])).toEqual([ITEM(1), ITEM(2)]);
  });

  it("the list is never written through a link, and only a list Studio wrote is ever removed", () => {
    const own = join(workspace, ".supervisor/requirements/p/_BACKLOG-2026-12-24-100000-picked-0123abcd.md");
    writeFileSync(own, "x");
    removePickedList(workspace, own);
    expect(existsSync(own)).toBe(true);
    symlinkSync(tmp, join(workspace, PICKED_DIR));
    expect(() => writePickedList(workspace, [ITEM(1)], T0)).toThrow();
  });
});
