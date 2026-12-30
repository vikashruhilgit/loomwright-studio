// D170 (2026-12-22, owner): seen live in workspace 3. The owner's Start added five items of a plan to run
// automate-2026-12-17-202218, but the plan row still offered Start and called every item open. The kernel's part:
// - each plan item says which unfinished run's Queue still holds it (`queued_in`, from the run files alone);
// - the workspace lanes read carries Loomwright's last fill (`fill`), so the row can say why an added item waits;
// - a Start whose open items are all in the running run already adds nothing and queues nothing (`already:`), even
//   for a run it could never join.
// Before this change `queued_in` and `fill` did not exist, and the last case queued a second run of the same items.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agentSettingsPath } from "../src/agents/index.js";
import { readAutomateHistory } from "../src/automate/run-history.js";
import { readRunState } from "../src/automate/run-state.js";
import { queuedRuns } from "../src/automate/run-queue.js";
import { RUN_JOIN_EVENT, startCockpitAction } from "../src/loomwright/actions.js";
import type { CockpitActionDeps, CockpitTarget } from "../src/loomwright/actions.js";
import { PINNED_COCKPIT_CONTRACTS, resolveCockpitContract } from "../src/loomwright/cockpit-contract.js";
import type { ResolvedCockpitContract } from "../src/loomwright/cockpit-contract.js";
import { workspaceLanes } from "../src/loomwright/lane-view.js";
import type { ScriptRun } from "../src/loomwright/lanes.js";
import { setProjectManager } from "../src/loomwright/project-crew.js";
import { QUEUE_ADD_ACTION } from "../src/loomwright/run-join.js";
import { resolvedPath } from "../src/protected-paths.js";
import { Store } from "../src/store/index.js";
import { makeCheckout } from "./fixtures/loomwright-run-files/harness.js";

const T0 = new Date("2026-12-22T02:10:00.000Z");
const REPO = "o/r";
const RUN = "automate-2026-12-17-202218";
const OLD = "automate-2026-12-10-100000";
const PLAN = ".supervisor/requirements/_BACKLOG-2026-12-06-090000-routing-and-ab-findings.md";
const ITEM = (n: string): string => `.supervisor/requirements/2026-12-06-${n}-item.md`;

let tmp: string;
let store: Store;
let workspace: string;
let ws: number;

/** A run file as Loomwright 18.32.2 writes one (per-PR, 5 lanes), with `queue` as its Queue lines. */
function runFile(id: string, queue: readonly string[], o: { status?: string; wave?: string; source?: string } = {}): void {
  const path = join(workspace, ".supervisor", "automate", `${id}.md`);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(
    path,
    [
      `# Automate Run: all open items (2026-12-17)`,
      `## Status: ${o.status ?? "running"}`,
      "## Source",
      `- backlog ${o.source ?? ".supervisor/requirements/_BACKLOG-2026-12-17-other.md"}`,
      "## Run Config",
      "- mode: safe (source: default) | limit: 43 | trust_unprotected: false (source: default)",
      "- parallel: 5",
      `- wave_mode: ${o.wave ?? "off (source: profile)"}`,
      "## Queue",
      ...queue,
      "## Current",
      "## Progress",
      "- 2026-12-22T02:08:29Z queue-add: added 2 item(s) by owner",
      "",
    ].join("\n"),
  );
}

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), "d170-planrow-"));
  store = new Store({ dataDir: join(tmp, "data") });
  workspace = makeCheckout(tmp, "loomwright", `https://github.com/${REPO}.git`);
  mkdirSync(join(workspace, ".supervisor", "requirements"), { recursive: true });
  writeFileSync(join(workspace, PLAN), `# Backlog: routed write seats\n\n## Status: pending\n\n## Checklist\n- [x] ${ITEM("203000")}\n- [ ] ${ITEM("090001")}\n- [ ] ${ITEM("090004")}\n- [ ] ${ITEM("090009")}\n`);
  for (const n of ["203000", "090001", "090004", "090009"]) writeFileSync(join(workspace, ITEM(n)), `# ${n}\n\n## Status: pending\n`);
  ws = Number(store.prepare("INSERT INTO saved_workspaces (path, repo, added_at, last_used_at) VALUES (?, ?, ?, ?)").run(workspace, REPO, T0.toISOString(), T0.toISOString()).lastInsertRowid);
});

afterEach(() => {
  if (store.isOpen) store.close();
  rmSync(tmp, { recursive: true, force: true });
});

describe("each plan item names the unfinished run that holds it (readBacklogPlans `queued_in`)", () => {
  it("an open Queue row of a running run, never a checked one, a done run's, or a lane's run file", () => {
    runFile(RUN, [`- [x] ${ITEM("203000")}`, `- [ ] ${ITEM("090001")}`, `- [ ] ${ITEM("090004")}`]);
    // A done run that also queued 090009: done runs hold nothing.
    runFile(OLD, [`- [ ] ${ITEM("090009")}`], { status: "done" });
    // L12's own run file names 090004 too: it is its parent's lane, never a run of its own.
    runFile(`${RUN}-L12`, [`- [ ] ${ITEM("090004")}`]);
    const h = readAutomateHistory(workspace, 0, 50);
    if (!h.ok) throw new Error("unreadable");
    const plan = h.plans.find((p) => p.path === PLAN);
    expect(plan?.items.map((i) => [i.path, i.queued_in])).toEqual([
      [ITEM("203000"), null],
      [ITEM("090001"), RUN],
      [ITEM("090004"), RUN],
      [ITEM("090009"), null],
    ]);
  });
});

describe("the workspace lanes read carries Loomwright's last fill (LaneRunView `fill`)", () => {
  const FILL = {
    schema_version: 1,
    parent_run_id: RUN,
    at: "2026-12-22T02:13:05Z",
    running: 1,
    max: 5,
    slots: [{ slot: 3, kind: "same_files", text: "same files as L11: docs/X.md (clears when: it frees once L11 merges)", fixable: false, fix: null, item: ITEM("090001"), lane: null }],
  };
  const lanesRun = (body: Record<string, unknown>): ScriptRun => async (_s, args) =>
    args.includes("--inbox")
      ? { code: 0, stdout: `${JSON.stringify({ schema_version: 1, parent_run_id: RUN, questions: [] })}\n`, stderr: "" }
      : { code: 0, stdout: `${JSON.stringify(body)}\n`, stderr: "" };

  beforeEach(() => {
    store.prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, 900, 'lwm', 'x', ?)").run(resolvedPath(workspace), RUN, T0.toISOString());
  });

  it("checked as the Lanes page checks it, beside the lanes", async () => {
    const [view] = await workspaceLanes(store, workspace, {
      run: lanesRun({ lanes: [{ lane: "L12", path: join(workspace, "lanes", "L12"), item: ITEM("090004"), state: "running", pr: "https://github.com/o/r/pull/1271" }], fill: FILL }),
      installOf: () => "/lw",
    });
    expect(view?.lanes.map((l) => [l.lane, l.item, l.state, l.pr])).toEqual([["L12", ITEM("090004"), "running", "https://github.com/o/r/pull/1271"]]);
    expect(view?.fill).toEqual({ at: FILL.at, running: 1, max: 5, slots: [{ slot: 3, kind: "same_files", text: FILL.slots[0]!.text, fixable: false, fix: null, item: ITEM("090001"), lane: null }] });
  });

  it("null when Loomwright wrote none or another schema", async () => {
    const none = await workspaceLanes(store, workspace, { run: lanesRun({ lanes: [] }), installOf: () => "/lw" });
    expect(none[0]?.fill).toBeNull();
    const other = await workspaceLanes(store, workspace, { run: lanesRun({ lanes: [], fill: { ...FILL, schema_version: 2 } }), installOf: () => "/lw" });
    expect(other[0]?.fill).toBeNull();
  });
});

describe("a Start whose open items are all in the running run adds nothing and queues nothing", () => {
  function crew(id: string): void {
    store.prepare("INSERT OR REPLACE INTO agents (id, display_name, avatar_shape, avatar_hue, status, created_by, charter_json) VALUES (?, ?, 'crab', 'crew-teal', 'active', 'owner', '{}')").run(id, id);
    const file = agentSettingsPath(store.dataDir, id);
    mkdirSync(join(file, ".."), { recursive: true });
    writeFileSync(file, JSON.stringify({ model: "claude-sonnet-4-5", permission_mode: "default", tool_policy: { allowedTools: ["Read"], allowedBashPrefixes: [] }, connectors: [], workspaces: [] }));
  }
  function contract(): ResolvedCockpitContract {
    const base = resolveCockpitContract({ plugin_version: "18.3.0", commands: Object.keys(PINNED_COCKPIT_CONTRACTS["18.3.0"]!.commands).map((name) => ({ name })) });
    const args = ["add", "<runfile>", "--item", "<items>", "--by", "owner", "--owner-command", "<owner_command>", "--json"];
    return { ...base, actions: [...base.actions, { name: QUEUE_ADD_ACTION, report: null, script: "scripts/automate-queue.sh", args, effect: "local-write", manual_only: true, never_from_host: false, needs_input: ["runfile", "items", "owner_command"], refuses: "…", source: "contract" }] } as ResolvedCockpitContract;
  }
  let calls = 0;
  const deps = (): CockpitActionDeps => ({
    store,
    now: () => T0,
    targetOf: (id) => (id === ws ? ({ workspace: { id: ws, path: workspace, repo: REPO }, installPath: join(tmp, "lw"), contract: contract() } satisfies CockpitTarget) : { error: "workspace_unknown", message: "no" }),
    sessions: { startSession: () => Promise.reject(new Error("never")), resumeSession: () => Promise.reject(new Error("never")), getSession: () => undefined },
    wrightSettings: () => ({ model: "claude-wright", permissionMode: "default" }),
    readRunState: (c) => readRunState(c),
    killSwitchEngaged: () => false,
    laneCommandEnv: () => ({}),
    queueAddRunner: async () => {
      calls++;
      return { code: 0, stdout: "{}", stderr: "" };
    },
  });

  beforeEach(() => {
    calls = 0;
    mkdirSync(join(tmp, "lw", "scripts"), { recursive: true });
    writeFileSync(join(tmp, "lw", "scripts", "automate-queue.sh"), "#!/bin/bash\n");
    crew("lwm");
    setProjectManager(store, ws, "lwm", T0);
    store.prepare("INSERT INTO loomwright_action_modes (workspace_id, action, mode, set_at, set_by) VALUES (?, 'automate', 'auto', ?, 'owner')").run(ws, T0.toISOString());
    store.prepare("INSERT INTO lane_runs (checkout, parent_run_id, coordinator_session, agent, owner_command, linked_at) VALUES (?, ?, 900, 'lwm', 'x', ?)").run(workspace, RUN, T0.toISOString());
  });

  for (const [what, wave] of [
    ["a run it could join", "off (source: profile)"],
    ["a wave run it could never join", "on (source: profile)"],
  ] as const) {
    it(`${what}: the outcome says so, Loomwright's add never runs, and no run is queued`, async () => {
      runFile(RUN, [`- [x] ${ITEM("203000")}`, `- [ ] ${ITEM("090001")}`, `- [ ] ${ITEM("090004")}`, `- [ ] ${ITEM("090009")}`], { wave });
      const s = await startCockpitAction(deps(), { workspaceId: ws, action: "automate", startedBy: "owner", args: ["--backlog", PLAN], ownerJoin: true });
      if (!s.ok || s.run === null) throw new Error(`not started: ${JSON.stringify(s)}`);
      const row = await s.done;
      expect(row.status).toBe("done");
      expect(row.outcome).toBe(`already: All 3 of its open items are already in the running run ${RUN}; nothing new was started.`);
      expect(calls).toBe(0);
      expect(queuedRuns(store)).toHaveLength(0);
      const event = store.prepare<[string], string>("SELECT payload_json FROM events WHERE kind = ? ORDER BY id DESC LIMIT 1").pluck().get(RUN_JOIN_EVENT);
      expect(JSON.parse(event ?? "{}")).toMatchObject({ run_id: RUN, joined: false, already: true });
    });
  }

  it("one open item the run doesn't hold: the start joins with just that one", async () => {
    runFile(RUN, [`- [ ] ${ITEM("090001")}`, `- [ ] ${ITEM("090004")}`]);
    const s = await startCockpitAction(deps(), { workspaceId: ws, action: "automate", startedBy: "owner", args: ["--backlog", PLAN], ownerJoin: true });
    if (!s.ok || s.run === null) throw new Error("not started");
    await s.done;
    expect(calls).toBe(1);
  });
});
